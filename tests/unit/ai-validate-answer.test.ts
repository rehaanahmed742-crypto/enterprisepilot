import { describe, expect, it } from "vitest";
import { validateAgentAnswer } from "@/lib/ai/validate-answer";
import type { EvidenceRef } from "@/lib/ai/types";

const ev = (summary: string): EvidenceRef => ({
  sourceType: "report",
  sourceId: "00000000-0000-0000-0000-000000000001",
  summary,
});

describe("validateAgentAnswer", () => {
  it("passes when every figure is cited", () => {
    expect(
      validateAgentAnswer({
        answer: "Net sales were 1250 in the period.",
        evidence: [ev("Net sales 1250 minor units")],
        missingData: [],
      }),
    ).toEqual([]);
  });

  it("flags uncited figures and normalizes separators", () => {
    const w = validateAgentAnswer({
      answer: "Sales were 9,999 but also 42.",
      evidence: [ev("Sales 9999")],
      missingData: [],
    });
    expect(w.join(" ")).toContain("Uncited figures");
    expect(w.join(" ")).toContain("42");
    expect(w.join(" ")).not.toContain("9,999");
  });

  it("flags profit language supported only by revenue evidence", () => {
    const w = validateAgentAnswer({
      answer: "Profit was 500.",
      evidence: [ev("Revenue 500")],
      missingData: [],
    });
    expect(w.join(" ")).toContain("Revenue must not be read as profit");
  });

  it("allows an explicit not-profit disclaimer", () => {
    const w = validateAgentAnswer({
      answer: "This is revenue, not profit: 500.",
      evidence: [ev("Revenue 500")],
      missingData: [],
    });
    expect(w.join(" ")).not.toContain("must not be read as profit");
  });

  it("warns on figures with no evidence and on missing data without evidence", () => {
    const w = validateAgentAnswer({
      answer: "Sales were 77.",
      evidence: [],
      missingData: ["no rows"],
    });
    expect(w.join(" ")).toContain("Insufficient data");
  });
});
