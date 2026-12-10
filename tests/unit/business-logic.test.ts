import { describe, expect, it } from "vitest";
import {
  MAX_MINOR_UNITS,
  assertMinorUnits,
  formatMinorUnits,
  multiplyMinorUnits,
  sumMinorUnits,
} from "@/lib/money";
import { csvCell, toCsv } from "@/lib/reporting/csv";

describe("deterministic integer minor-unit money", () => {
  it("multiplies exactly and rejects overflow, fractions, and negatives", () => {
    expect(multiplyMinorUnits(1999, 3)).toBe(5997);
    expect(sumMinorUnits([100, 250, 650])).toBe(1000);
    expect(() => multiplyMinorUnits(1.5, 2)).toThrow(RangeError);
    expect(() => multiplyMinorUnits(-1, 2)).toThrow(RangeError);
    expect(() => multiplyMinorUnits(10, 0)).toThrow(RangeError);
    expect(() => assertMinorUnits(MAX_MINOR_UNITS + 1)).toThrow(RangeError);
    expect(() => sumMinorUnits([MAX_MINOR_UNITS, 1])).toThrow(RangeError);
  });

  it("formats for display without changing stored values", () => {
    expect(formatMinorUnits(12345, 2, "USD")).toBe("USD 123.45");
    expect(formatMinorUnits(1500, 0, "JPY")).toBe("JPY 1500");
    expect(formatMinorUnits(1234, 3, "BHD")).toBe("BHD 1.234");
  });
});

describe("CSV formula-injection protection", () => {
  it("neutralizes leading formula characters", () => {
    expect(csvCell("=SUM(A1:A9)")).toBe("'=SUM(A1:A9)");
    expect(csvCell("+cmd")).toBe("'+cmd");
    expect(csvCell('@HYPERLINK("x")')).toBe('"\'@HYPERLINK(""x"")"');
    expect(csvCell("-2+3+cmd")).toBe("'-2+3+cmd");
  });

  it("quotes embedded commas, quotes and newlines correctly", () => {
    expect(csvCell('North, "Best" Store')).toBe('"North, ""Best"" Store"');
    expect(toCsv(["sku", "name"], [["A-1", "=evil()"]])).toBe(
      "sku,name\r\nA-1,'=evil()\r\n",
    );
  });

  it("rejects ragged rows", () => {
    expect(() => toCsv(["a", "b"], [["1"]])).toThrow(RangeError);
  });
});
