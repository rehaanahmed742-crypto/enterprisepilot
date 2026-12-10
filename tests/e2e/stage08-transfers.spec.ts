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

test.describe("Stage 08 inter-branch transfers workflows", () => {
  test("executes full cross-actor lifecycle: mgr.nyc stocks & submits, four-eyes blocks self-approval, admin.peer approves & dispatches, mgr.bkn confirms receipt", async ({
    page,
  }) => {
    test.skip(!isPublicConfigured(), "Hosted Supabase configuration missing.");
    const password = (process.env.EP_TEST_USER_PASSWORD ?? "").trim();
    test.skip(!password, "EP_TEST_USER_PASSWORD missing.");

    const tag = Date.now().toString(36).slice(-5).toUpperCase();
    const restockNote = `E2E Stage 08 pre-transfer stock ${tag}`;

    // 1. Sign in mgr.nyc and stock +10 units of SKU-ESP-001 at BR-NYC on /inventory
    await page.goto("/login");
    await page.getByLabel("Work email").fill("mgr.nyc@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await page.goto("/inventory");
    await expect(
      page.getByRole("heading", { name: /Inventory & Catalog Control/ }),
    ).toBeVisible();
    await expect(page.getByLabel("Target Branch")).toContainText("BR-NYC");

    const adjProductSelect = page.getByLabel("Active Product SKU");
    const espInvOption = adjProductSelect.locator("option", { hasText: "SKU-ESP-001" });
    const espInvValue = await espInvOption.getAttribute("value");
    if (!espInvValue) {
      throw new Error("Expected SKU-ESP-001 option in inventory adjustment selector.");
    }
    await adjProductSelect.selectOption(espInvValue);
    await page.getByLabel("Adjustment Reason").selectOption("INITIAL_LOAD");
    await page.getByLabel("Whole-Unit Quantity Delta").fill("10");
    await page.getByLabel("Reason Notes (Required)").fill(restockNote);
    await page.getByRole("button", { name: "Record Stock Movement" }).click();
    await expect(
      page.getByText(/Recorded ledger entry .* Available balance is now/),
    ).toBeVisible();

    // 2. Navigate to /transfers and create & submit a 2-unit transfer BR-NYC -> BR-BKN
    await page.goto("/transfers");
    await expect(
      page.getByRole("heading", { name: /Inter-Branch Transfers/ }),
    ).toBeVisible();
    await expect(page.getByText("Create Inter-Branch Transfer")).toBeVisible();

    const sourceSelect = page.getByLabel("Source branch");
    const nycOptionValue = await sourceSelect
      .locator("option", { hasText: "BR-NYC" })
      .getAttribute("value");
    if (!nycOptionValue) {
      throw new Error("Expected BR-NYC option in Source branch selector.");
    }
    await sourceSelect.selectOption(nycOptionValue);

    const destSelect = page.getByLabel("Destination branch");
    const bknOptionValue = await destSelect
      .locator("option", { hasText: "BR-BKN" })
      .getAttribute("value");
    if (!bknOptionValue) {
      throw new Error("Expected BR-BKN option in Destination branch selector.");
    }
    await destSelect.selectOption(bknOptionValue);

    const skuSelect = page.getByLabel("Product SKU", { exact: true });
    const transferEspValue = await skuSelect
      .locator("option", { hasText: "SKU-ESP-001" })
      .getAttribute("value");
    if (!transferEspValue) {
      throw new Error("Expected SKU-ESP-001 option in transfer Product SKU selector.");
    }
    await skuSelect.selectOption(transferEspValue);

    await page.getByLabel("Transfer quantity", { exact: true }).fill("2");
    await page.getByRole("button", { name: "Create & Submit Request" }).click();

    const actionBanner = page.getByTestId("transfer-action-banner");
    await expect(actionBanner).toBeVisible();
    await expect(actionBanner).toContainText("Status: REQUESTED");

    const bannerText = await actionBanner.textContent();
    const transferIdMatch = bannerText?.match(/Transfer\s+([0-9a-f-]{36})/i);
    const transferId = transferIdMatch?.[1];
    if (!transferId) {
      throw new Error(
        `Could not extract Transfer ID from confirmation banner: ${bannerText ?? ""}`,
      );
    }

    const mgrNycCard = page.locator(`[data-transfer-id="${transferId}"]`);
    await expect(mgrNycCard).toBeVisible();
    await expect(mgrNycCard).toContainText("REQUESTED");
    await expect(mgrNycCard).toContainText("BR-NYC -> BR-BKN");
    await expect(mgrNycCard).toContainText("SKU-ESP-001");
    await expect(mgrNycCard).toContainText("creator/editor cannot approve own transfer");
    await expect(
      mgrNycCard.getByRole("button", { name: "Approve Transfer" }),
    ).toHaveCount(0);

    // 3. Sign out mgr.nyc, sign in admin.peer to approve and dispatch
    await page.getByRole("button", { name: "Sign out" }).first().click();
    await expect(page).toHaveURL(/\/login/);

    await page.getByLabel("Work email").fill("admin.peer@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await page.goto("/transfers");
    await expect(
      page.getByRole("heading", { name: /Inter-Branch Transfers/ }),
    ).toBeVisible();

    const peerCard = page.locator(`[data-transfer-id="${transferId}"]`);
    await expect(peerCard).toBeVisible();
    await expect(peerCard).toContainText("REQUESTED");

    await peerCard.getByRole("button", { name: "Approve Transfer" }).click();
    await expect(actionBanner).toBeVisible();
    await expect(actionBanner).toContainText(transferId);
    await expect(actionBanner).toContainText("Status: APPROVED");
    await expect(peerCard).toContainText("APPROVED");
    await expect(peerCard).toContainText("Approved by:");

    const dispatchButton = peerCard.getByRole("button", { name: "Dispatch Transfer" });
    await expect(dispatchButton).toBeVisible();
    await dispatchButton.click();

    await expect(actionBanner).toContainText(transferId);
    await expect(actionBanner).toContainText("Status: DISPATCHED");
    await expect(actionBanner).toContainText("stock ledger entries posted");
    await expect(peerCard).toContainText("DISPATCHED");
    await expect(peerCard).toContainText("Dispatched by:");

    // 4. Sign out admin.peer, sign in mgr.bkn to confirm destination receipt
    await page.getByRole("button", { name: "Sign out" }).first().click();
    await expect(page).toHaveURL(/\/login/);

    await page.getByLabel("Work email").fill("mgr.bkn@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await page.goto("/transfers");
    await expect(
      page.getByRole("heading", { name: /Inter-Branch Transfers/ }),
    ).toBeVisible();

    const destCard = page.locator(`[data-transfer-id="${transferId}"]`);
    await expect(destCard).toBeVisible();
    await expect(destCard).toContainText("DISPATCHED");
    await expect(destCard).toContainText("Hidden by branch scope");

    await destCard.getByRole("button", { name: "Confirm Receipt" }).click();
    await expect(actionBanner).toBeVisible();
    await expect(actionBanner).toContainText(transferId);
    await expect(actionBanner).toContainText("Status: RECEIVED");
    await expect(actionBanner).toContainText("stock ledger entries posted");
    await expect(destCard).toContainText("RECEIVED");
    await expect(destCard).toContainText("Received by:");
  });

  test("role gates: sales_staff receives Access Denied on /transfers and read_only_analyst sees read-only queue without action buttons", async ({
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

    await page.goto("/transfers");
    await expect(page.getByText(/Access Denied/)).toBeVisible();

    await page.getByRole("button", { name: "Sign out" }).first().click();
    await expect(page).toHaveURL(/\/login/);

    await page.getByLabel("Work email").fill("analyst.org@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await page.goto("/transfers");
    await expect(
      page.getByRole("heading", { name: /Inter-Branch Transfers/ }),
    ).toBeVisible();
    await expect(page.getByText("Transfer Queue & History")).toBeVisible();
    await expect(page.getByText("Read-Only", { exact: true })).toBeVisible();

    await expect(page.getByText("Create Inter-Branch Transfer")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save Draft" })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Create & Submit Request" }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Submit Request" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Approve Transfer" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Reject Transfer" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Cancel Transfer" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Dispatch Transfer" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Confirm Receipt" })).toHaveCount(0);
  });
});
