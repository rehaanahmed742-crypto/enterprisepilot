import { expect, test } from "@playwright/test";
import {
  loadRunnerEnvFile,
  resolvePublicSupabaseKey,
} from "../../scripts/env-loader.mjs";

loadRunnerEnvFile();

function isPublicConfigured(): boolean {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim();
  const key = resolvePublicSupabaseKey();
  return Boolean(url && key);
}

test.describe("Stage 07 sales & returns workflows", () => {
  test("sales_staff records a multi-unit sale and processes a partial RESTOCKABLE return cleanly", async ({
    page,
  }) => {
    test.skip(!isPublicConfigured(), "Hosted Supabase configuration missing.");
    const password = (process.env.EP_TEST_USER_PASSWORD ?? "").trim();
    test.skip(!password, "EP_TEST_USER_PASSWORD missing.");

    const tag = Date.now().toString(36).slice(-5).toUpperCase();
    const saleNote = `E2E sale ${tag}`;
    const returnReason = `E2E return ${tag}`;

    await page.goto("/login");
    await page.getByLabel("Work email").fill("sales.nyc@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await page.goto("/sales");
    await expect(page.getByRole("heading", { name: "Sales & Returns" })).toBeVisible();
    await expect(page.getByText("POS Checkout")).toBeVisible();
    await expect(page.getByLabel("Target Branch")).toContainText("BR-NYC");

    // Select SKU-FLT-003 (high-stock seeded consumable in BR-NYC)
    const productSelect = page.getByLabel("Product SKU", { exact: true });
    const filterOption = productSelect.locator("option", { hasText: "SKU-FLT-003" });
    const filterValue = await filterOption.getAttribute("value");
    if (!filterValue) {
      throw new Error("Expected SKU-FLT-003 option in POS Checkout product selector.");
    }
    await productSelect.selectOption(filterValue);

    await page.getByLabel("Whole-Unit Quantity", { exact: true }).fill("2");
    await page.getByLabel("Sale Notes (Optional)").fill(saleNote);
    await page.getByRole("button", { name: "Complete Sale" }).click();

    const receiptBanner = page
      .getByRole("status")
      .filter({ hasText: "Sale Completed — Receipt Confirmed" });
    await expect(receiptBanner).toBeVisible();
    await expect(receiptBanner).toContainText("SKU-FLT-003");

    const receiptText = await receiptBanner.textContent();
    const saleIdMatch = receiptText?.match(/Sale ID:\s*([0-9a-f-]{36})/i);
    const saleId = saleIdMatch?.[1];
    if (!saleId) {
      throw new Error(
        `Could not extract Sale ID from receipt banner text: ${receiptText ?? ""}`,
      );
    }

    const recentSalesCard = page.locator('[data-slot="card"]').filter({
      has: page.locator('[data-slot="card-title"]', { hasText: "Recent Sales" }),
    });
    const saleRow = recentSalesCard.locator("tbody tr").filter({ hasText: saleId });
    await expect(saleRow).toBeVisible();
    await expect(saleRow).toContainText("SKU-FLT-003");
    await expect(saleRow).toContainText("Returned: 0 · Eligible: 2");

    // Process a partial RESTOCKABLE return of 1 unit on that sale
    await saleRow.getByRole("button", { name: "Process Return" }).click();

    const returnPanel = page.locator('[data-slot="card"]').filter({
      has: page.locator('[data-slot="card-title"]', { hasText: "Process Return" }),
    });
    await expect(returnPanel).toBeVisible();
    await expect(returnPanel).toContainText(saleId);

    await returnPanel.getByLabel("Return Quantity (SKU-FLT-003)").fill("1");
    await returnPanel.getByLabel("Condition (SKU-FLT-003)").selectOption("RESTOCKABLE");
    await returnPanel.getByLabel("Return Reason").fill(returnReason);
    await returnPanel.getByRole("button", { name: "Submit Return" }).click();

    const refundBanner = page
      .getByRole("status")
      .filter({ hasText: "Return Completed — Refund Confirmed" });
    await expect(refundBanner).toBeVisible();
    await expect(refundBanner).toContainText(saleId);
    await expect(refundBanner).toContainText("SKU-FLT-003");
    await expect(refundBanner).toContainText("RESTOCKABLE");

    const returnsHistoryCard = page.locator('[data-slot="card"]').filter({
      has: page.locator('[data-slot="card-title"]', {
        hasText: "Completed Returns History",
      }),
    });
    const returnRow = returnsHistoryCard
      .locator("tbody tr")
      .filter({ hasText: returnReason });
    await expect(returnRow).toBeVisible();
    await expect(returnRow).toContainText(saleId);
    await expect(returnRow).toContainText("SKU-FLT-003");
    await expect(returnRow).toContainText("RESTOCKABLE");

    await expect(saleRow).toContainText("Returned: 1 · Eligible: 1");
  });

  test("role gates: read_only_analyst views sales history read-only without POS checkout or return forms", async ({
    page,
  }) => {
    test.skip(!isPublicConfigured(), "Hosted Supabase configuration missing.");
    const password = (process.env.EP_TEST_USER_PASSWORD ?? "").trim();
    test.skip(!password, "EP_TEST_USER_PASSWORD missing.");

    await page.goto("/login");
    await page.getByLabel("Work email").fill("analyst.org@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await page.goto("/sales");
    await expect(page.getByRole("heading", { name: "Sales & Returns" })).toBeVisible();
    await expect(page.getByText("Recent Sales", { exact: true })).toBeVisible();
    await expect(page.getByText("Completed Returns History")).toBeVisible();

    await expect(page.getByText("POS Checkout")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Complete Sale" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Process Return" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Submit Return" })).toHaveCount(0);
  });
});
