import { describe, expect, it } from "vitest";
import { recordReturnAction, recordSaleAction } from "@/app/actions/sales";
import { MAX_MINOR_UNITS } from "@/lib/money";
import { calculateSalePreviewMinor } from "@/lib/services/sales";

const VALID_BRANCH_ID = "00000000-0000-4000-8000-000000000001";
const VALID_PRODUCT_ID = "00000000-0000-4000-8000-000000000002";
const VALID_SALE_ID = "00000000-0000-4000-8000-000000000003";
const VALID_SALE_ITEM_ID = "00000000-0000-4000-8000-000000000004";

describe("Stage 07 sales monetary preview & action validation helpers", () => {
  it("computes deterministic multi-line integer totals in minor units", () => {
    expect(calculateSalePreviewMinor([])).toBe(0);
    expect(
      calculateSalePreviewMinor([
        { unitPriceMinor: 2450, quantity: 2 },
        { unitPriceMinor: 1150, quantity: 3 },
        { unitPriceMinor: 0, quantity: 4 },
      ]),
    ).toBe(8350);
    expect(
      calculateSalePreviewMinor([{ unitPriceMinor: MAX_MINOR_UNITS, quantity: 1 }]),
    ).toBe(MAX_MINOR_UNITS);
  });

  it("rejects zero, negative, fractional, and non-finite inputs in calculateSalePreviewMinor", () => {
    expect(calculateSalePreviewMinor([{ unitPriceMinor: 1000, quantity: 0 }])).toBeNull();
    expect(
      calculateSalePreviewMinor([{ unitPriceMinor: 1000, quantity: -2 }]),
    ).toBeNull();
    expect(
      calculateSalePreviewMinor([{ unitPriceMinor: 1000, quantity: 1.5 }]),
    ).toBeNull();
    expect(calculateSalePreviewMinor([{ unitPriceMinor: -1, quantity: 1 }])).toBeNull();
    expect(
      calculateSalePreviewMinor([{ unitPriceMinor: 19.99, quantity: 1 }]),
    ).toBeNull();
    expect(
      calculateSalePreviewMinor([{ unitPriceMinor: Number.NaN, quantity: 1 }]),
    ).toBeNull();
    expect(
      calculateSalePreviewMinor([{ unitPriceMinor: 100, quantity: 1_000_000_001 }]),
    ).toBeNull();
  });

  it("rejects single-line and multi-line overflows past MAX_MINOR_UNITS", () => {
    expect(
      calculateSalePreviewMinor([{ unitPriceMinor: MAX_MINOR_UNITS + 1, quantity: 1 }]),
    ).toBeNull();
    expect(
      calculateSalePreviewMinor([{ unitPriceMinor: MAX_MINOR_UNITS, quantity: 2 }]),
    ).toBeNull();
    expect(
      calculateSalePreviewMinor([
        { unitPriceMinor: MAX_MINOR_UNITS - 50, quantity: 1 },
        { unitPriceMinor: 51, quantity: 1 },
      ]),
    ).toBeNull();
  });

  it("validates recordSaleAction Zod schema before touching auth or database", async () => {
    const emptyItems = await recordSaleAction({
      branchId: VALID_BRANCH_ID,
      items: [],
      idempotencyKey: "sale-idem-0001",
    });
    expect(emptyItems.ok).toBe(false);
    if (!emptyItems.ok) expect(emptyItems.error.code).toBe("VALIDATION_ERROR");

    const negativeQty = await recordSaleAction({
      branchId: VALID_BRANCH_ID,
      items: [{ productId: VALID_PRODUCT_ID, quantity: -3 }],
      idempotencyKey: "sale-idem-0002",
    });
    expect(negativeQty.ok).toBe(false);
    if (!negativeQty.ok) expect(negativeQty.error.code).toBe("VALIDATION_ERROR");

    const zeroQty = await recordSaleAction({
      branchId: VALID_BRANCH_ID,
      items: [{ productId: VALID_PRODUCT_ID, quantity: 0 }],
      idempotencyKey: "sale-idem-0003",
    });
    expect(zeroQty.ok).toBe(false);
    if (!zeroQty.ok) expect(zeroQty.error.code).toBe("VALIDATION_ERROR");

    const fractionalQty = await recordSaleAction({
      branchId: VALID_BRANCH_ID,
      items: [{ productId: VALID_PRODUCT_ID, quantity: 2.5 }],
      idempotencyKey: "sale-idem-0004",
    });
    expect(fractionalQty.ok).toBe(false);
    if (!fractionalQty.ok) expect(fractionalQty.error.code).toBe("VALIDATION_ERROR");

    const shortKey = await recordSaleAction({
      branchId: VALID_BRANCH_ID,
      items: [{ productId: VALID_PRODUCT_ID, quantity: 1 }],
      idempotencyKey: "   short ",
    });
    expect(shortKey.ok).toBe(false);
    if (!shortKey.ok) expect(shortKey.error.code).toBe("VALIDATION_ERROR");

    const badBranch = await recordSaleAction({
      branchId: "not-a-uuid",
      items: [{ productId: VALID_PRODUCT_ID, quantity: 1 }],
      idempotencyKey: "sale-idem-0005",
    });
    expect(badBranch.ok).toBe(false);
    if (!badBranch.ok) expect(badBranch.error.code).toBe("VALIDATION_ERROR");

    const longNotes = await recordSaleAction({
      branchId: VALID_BRANCH_ID,
      items: [{ productId: VALID_PRODUCT_ID, quantity: 1 }],
      idempotencyKey: "sale-idem-0006",
      notes: "x".repeat(1001),
    });
    expect(longNotes.ok).toBe(false);
    if (!longNotes.ok) expect(longNotes.error.code).toBe("VALIDATION_ERROR");
  });

  it("validates recordReturnAction Zod schema before touching auth or database", async () => {
    const emptyItems = await recordReturnAction({
      branchId: VALID_BRANCH_ID,
      originalSaleId: VALID_SALE_ID,
      items: [],
      reason: "Customer changed mind",
      idempotencyKey: "return-idem-0001",
    });
    expect(emptyItems.ok).toBe(false);
    if (!emptyItems.ok) expect(emptyItems.error.code).toBe("VALIDATION_ERROR");

    const negativeQty = await recordReturnAction({
      branchId: VALID_BRANCH_ID,
      originalSaleId: VALID_SALE_ID,
      items: [{ saleItemId: VALID_SALE_ITEM_ID, quantity: -1, condition: "RESTOCKABLE" }],
      reason: "Defective seal",
      idempotencyKey: "return-idem-0002",
    });
    expect(negativeQty.ok).toBe(false);
    if (!negativeQty.ok) expect(negativeQty.error.code).toBe("VALIDATION_ERROR");

    const fractionalQty = await recordReturnAction({
      branchId: VALID_BRANCH_ID,
      originalSaleId: VALID_SALE_ID,
      items: [
        { saleItemId: VALID_SALE_ITEM_ID, quantity: 1.25, condition: "RESTOCKABLE" },
      ],
      reason: "Partial pack",
      idempotencyKey: "return-idem-0003",
    });
    expect(fractionalQty.ok).toBe(false);
    if (!fractionalQty.ok) expect(fractionalQty.error.code).toBe("VALIDATION_ERROR");

    const shortKey = await recordReturnAction({
      branchId: VALID_BRANCH_ID,
      originalSaleId: VALID_SALE_ID,
      items: [{ saleItemId: VALID_SALE_ITEM_ID, quantity: 1, condition: "RESTOCKABLE" }],
      reason: "Customer return",
      idempotencyKey: "too-sh",
    });
    expect(shortKey.ok).toBe(false);
    if (!shortKey.ok) expect(shortKey.error.code).toBe("VALIDATION_ERROR");

    const missingReason = await recordReturnAction({
      branchId: VALID_BRANCH_ID,
      originalSaleId: VALID_SALE_ID,
      items: [
        { saleItemId: VALID_SALE_ITEM_ID, quantity: 1, condition: "NON_RESTOCKABLE" },
      ],
      reason: "   ",
      idempotencyKey: "return-idem-0004",
    });
    expect(missingReason.ok).toBe(false);
    if (!missingReason.ok) expect(missingReason.error.code).toBe("VALIDATION_ERROR");

    const invalidCondition = await recordReturnAction({
      branchId: VALID_BRANCH_ID,
      originalSaleId: VALID_SALE_ID,
      items: [
        {
          saleItemId: VALID_SALE_ITEM_ID,
          quantity: 1,
          condition: "DAMAGED" as unknown as "RESTOCKABLE",
        },
      ],
      reason: "Broken seal",
      idempotencyKey: "return-idem-0005",
    });
    expect(invalidCondition.ok).toBe(false);
    if (!invalidCondition.ok) {
      expect(invalidCondition.error.code).toBe("VALIDATION_ERROR");
    }
  });
});
