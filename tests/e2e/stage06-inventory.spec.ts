import { expect, test } from "@playwright/test";
import {
  loadRunnerEnvFile,
  resolvePublicSupabaseKey,
} from "../../scripts/env-loader.mjs";

loadRunnerEnvFile();

function isPublicConfigured() {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim();
  const key = resolvePublicSupabaseKey();
  return Boolean(url && key);
}

test.describe("Stage 06 inventory workflows", () => {
  test("org_admin creates SKU, receives stock, verifies ledger & low-stock filter, and archives SKU cleanly", async ({
    page,
  }) => {
    test.skip(!isPublicConfigured(), "Hosted Supabase configuration missing.");
    const password = (process.env.EP_TEST_USER_PASSWORD ?? "").trim();
    test.skip(!password, "EP_TEST_USER_PASSWORD missing.");

    const tag = Date.now().toString(36).slice(-5).toUpperCase();
    const sku = `E2E-SKU-${tag}`;
    const receiptNote = `Playwright stage 06 receipt ${tag}`;

    await page.goto("/login");
    await page.getByLabel("Work email").fill("admin.primary@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await page.goto("/inventory");
    await expect(
      page.getByRole("heading", { name: /Inventory & Catalog Control/ }),
    ).toBeVisible();

    // Create SKU via catalog form (guard against SSR-before-hydration controlled input reset)
    const skuInput = page.getByLabel("SKU", { exact: true });
    await expect(async () => {
      await skuInput.fill(sku);
      await expect(skuInput).toHaveValue(sku);
    }).toPass({ timeout: 10_000 });
    await page.getByLabel("Product Category").fill("Hardware");
    await page.getByLabel("Product Name").fill(`E2E Probe Item ${tag}`);
    await page.getByLabel(/Unit Price/).fill("42.50");
    await page.getByLabel("Low-Stock Reorder Threshold").fill("10");
    await expect(skuInput).toHaveValue(sku);
    await page.getByRole("button", { name: "Create Product" }).click();
    await expect(page.getByText(`Created SKU ${sku}`)).toBeVisible();

    // Filter to the created SKU
    await page.getByLabel("Search SKU, Name, or Category").fill(sku);
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await expect(page.locator("table").first()).toContainText(sku);

    // Low-stock badge shown while balance is 0 <= 10
    await expect(page.locator("table").first()).toContainText("Low Stock");

    // Click "Stock" row action to prefill stock adjustment form
    await page.getByRole("button", { name: "Stock" }).first().click();
    await page.getByLabel("Whole-Unit Quantity Delta").fill("15");
    await page.getByLabel("Reason Notes (Required)").fill(receiptNote);
    await page.getByRole("button", { name: "Record Stock Movement" }).click();
    await expect(page.getByText(/Available balance is now 15/)).toBeVisible();

    // Ledger displays the receipt note
    await expect(page.locator("table").nth(1)).toContainText(receiptNote);

    // Archive preserves ledger entry while moving SKU to archived view
    await page.getByRole("button", { name: "Archive" }).first().click();
    await expect(page.getByText(/archived \(history preserved\)/)).toBeVisible();
    await expect(page.locator("table").nth(1)).toContainText(receiptNote);

    // Archived SKUs are hidden in Active view but searchable in Archived view
    await page.getByLabel("Catalog Status").selectOption("archived");
    await expect(page.locator("table").first()).toContainText(sku);
  });

  test("role gates: sales_staff views inventory read-only and cannot access catalog or stock mutations", async ({
    page,
  }) => {
    test.skip(!isPublicConfigured(), "Hosted Supabase configuration missing.");
    const password = (process.env.EP_TEST_USER_PASSWORD ?? "").trim();
    test.skip(!password, "EP_TEST_USER_PASSWORD missing.");

    await page.goto("/login");
    await page.getByLabel("Work email").fill("sales.nyc@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await page.goto("/inventory");
    await expect(
      page.getByRole("heading", { name: /Inventory & Catalog Control/ }),
    ).toBeVisible();
    await expect(page.getByText("Create Catalog SKU")).toHaveCount(0);
    await expect(page.getByText("Receive & Adjust Branch Stock")).toHaveCount(0);
    await expect(page.locator("table").first()).toContainText("SKU-ESP-001");
  });
});
