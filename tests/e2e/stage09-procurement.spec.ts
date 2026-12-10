import { expect, test, type Locator, type Page } from "@playwright/test";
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

const DEMO_USERS = {
  proc: "proc.primary@demo.enterprisepilot.test",
  approver: "admin.peer@demo.enterprisepilot.test",
  receiver: "mgr.bkn@demo.enterprisepilot.test",
  sales: "sales.nyc@demo.enterprisepilot.test",
  analyst: "analyst.org@demo.enterprisepilot.test",
} as const;

const SECTION_TITLES = [
  "Internal Supplier Directory",
  "Supplier SKU Cost Mapping",
  "Create Internal Purchase Order",
  "Purchase Orders",
  "Receive Goods",
] as const;

async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/");
}

async function signOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await expect(page).toHaveURL(/\/login/);
}

/**
 * Other E2E specs may leave a branch scope selected in shared demo state;
 * reset to org-wide so every created PO is visible regardless of actor.
 */
async function resetBranchScope(page: Page): Promise<void> {
  const scope = page.getByLabel("Active branch scope", { exact: true }).first();
  if ((await scope.count()) > 0) {
    await scope.selectOption("all");
  }
}

async function optionValue(select: Locator, visibleText: string): Promise<string> {
  const option = select.locator("option", { hasText: visibleText });
  const value = await option.getAttribute("value");
  if (!value) {
    throw new Error(`Expected option containing "${visibleText}" in selector.`);
  }
  return value;
}

async function selectByText(select: Locator, visibleText: string): Promise<void> {
  await select.selectOption(await optionValue(select, visibleText));
}

async function expectWorkspaceHeading(page: Page): Promise<void> {
  await expect(
    page.getByRole("heading", { name: "Procurement & Supplier Control" }),
  ).toBeVisible();
}

async function expectWorkspaceShell(page: Page): Promise<void> {
  await expectWorkspaceHeading(page);
  for (const title of SECTION_TITLES) {
    await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
  }
}

function poCardFor(page: Page, supplierCode: string): Locator {
  return page.getByTestId("po-card").filter({ hasText: supplierCode }).first();
}

/**
 * The action forms reveal a reason/notes field after the card button is
 * clicked. Fill it and submit with the same named action button.
 */
async function submitCardAction(
  _page: Page,
  card: Locator,
  buttonName: string,
  reasonLabel: string,
  reasonText: string,
): Promise<void> {
  const reasonField = card.getByLabel(reasonLabel, { exact: true });
  if ((await reasonField.count()) === 0) {
    await card.getByRole("button", { name: buttonName }).first().click();
  }
  // Scope strictly to this card: many other orders may render the same
  // reason/button labels, and page-level .last() would act on the wrong PO.
  await card.getByLabel(reasonLabel, { exact: true }).fill(reasonText);
  await card.getByRole("button", { name: buttonName }).click();
}

test.describe("Stage 09 procurement workflows", () => {
  test("runs the full cross-actor lifecycle: procurement creates supplier/cost/PO, four-eyes blocks self-approval, peer approves, destination manager receives", async ({
    page,
  }) => {
    test.skip(!isPublicConfigured(), "Hosted Supabase configuration missing.");
    const password = (process.env.EP_TEST_USER_PASSWORD ?? "").trim();
    test.skip(!password, "EP_TEST_USER_PASSWORD missing.");

    const tag = Date.now().toString(36).slice(-5).toUpperCase();
    const supplierCode = `E2ESUP-${tag}`;
    const supplierName = `E2E Internal Supplier ${tag}`;

    // 1. Procurement manager seeds the internal supplier directory and cost map.
    await signIn(page, DEMO_USERS.proc, password);
    await page.goto("/procurement");
    await expectWorkspaceShell(page);
    await resetBranchScope(page);

    await page.getByLabel("Supplier Code", { exact: true }).fill(supplierCode);
    await page.getByLabel("Supplier Name", { exact: true }).fill(supplierName);
    await page.getByLabel("Lead Time (Days)", { exact: true }).fill("3");
    await page.getByLabel("Contact Notes", { exact: true }).fill(`E2E contact ${tag}`);
    await page.getByRole("button", { name: "Create Supplier" }).click();
    await expect(page.getByText(supplierCode, { exact: true }).first()).toBeVisible();

    // "Supplier" appears in both forms; first = cost mapping, last = PO form.
    await selectByText(
      page.getByLabel("Supplier", { exact: true }).first(),
      supplierCode,
    );
    await selectByText(page.getByLabel("SKU", { exact: true }).first(), "SKU-ESP-001");
    await page.getByLabel("Unit Cost (Minor Units)", { exact: true }).fill("2100");
    await page.getByRole("button", { name: "Save Supplier Cost" }).click();

    // 2. Create a draft PO for BR-BKN, then submit it.
    await selectByText(page.getByLabel("Supplier", { exact: true }).last(), supplierCode);
    await selectByText(page.getByLabel("Destination Branch", { exact: true }), "BR-BKN");
    await selectByText(page.getByLabel("SKU", { exact: true }).last(), "SKU-ESP-001");
    await page.getByLabel("Ordered Quantity", { exact: true }).fill("2");
    await page.getByLabel("Unit Cost", { exact: true }).fill("2100");
    await page.getByRole("button", { name: "Create Purchase Order" }).click();

    let card = poCardFor(page, supplierCode);
    await expect(card).toBeVisible();
    await expect(card).toContainText("DRAFT");
    await card.getByRole("button", { name: "Submit Order" }).click();
    await expect(card).toContainText("PENDING_APPROVAL");

    // Creator/editor cannot approve or reject their own order.
    await expect(card.getByRole("button", { name: "Approve Order" })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Reject Order" })).toHaveCount(0);

    // 3. A different org admin approves it.
    await signOut(page);
    await signIn(page, DEMO_USERS.approver, password);
    await page.goto("/procurement");
    await expectWorkspaceShell(page);
    await resetBranchScope(page);

    card = poCardFor(page, supplierCode);
    await expect(card).toBeVisible();
    await expect(card).toContainText("PENDING_APPROVAL");
    await expect(card.getByRole("button", { name: "Approve Order" })).toBeVisible();
    await card.getByRole("button", { name: "Approve Order" }).click();
    await expect(card).toContainText("APPROVED");
    await expect(card).toContainText("Approved by");

    // 4. The destination branch manager records a goods receipt.
    await signOut(page);
    await signIn(page, DEMO_USERS.receiver, password);
    await page.goto("/procurement");
    await expectWorkspaceHeading(page);
    await resetBranchScope(page);

    card = poCardFor(page, supplierCode);
    await expect(card).toBeVisible();
    await expect(card).toContainText("APPROVED");
    await card.getByRole("button", { name: "Receive" }).click();

    const receiveRegion = page.getByRole("region", { name: "Receive Goods" });
    await expect(receiveRegion).toBeVisible();
    await selectByText(
      receiveRegion.getByLabel("Purchase Order", { exact: true }),
      supplierCode,
    );
    await receiveRegion
      .getByLabel("Idempotency Key", { exact: true })
      .fill(`e2e-s09-receipt-${tag}`.toLowerCase());
    await receiveRegion
      .getByLabel("Receipt Notes", { exact: true })
      .fill(`E2E goods receipt ${tag}`);
    await receiveRegion
      .getByLabel(/Receive quantity/)
      .first()
      .fill("1");
    await receiveRegion.getByRole("button", { name: "Record Goods Receipt" }).click();
    await expect(card).toContainText(/PARTIALLY_RECEIVED|RECEIVED/);
  });

  test("rejects with a reason and cancels with a reason", async ({ page }) => {
    test.skip(!isPublicConfigured(), "Hosted Supabase configuration missing.");
    const password = (process.env.EP_TEST_USER_PASSWORD ?? "").trim();
    test.skip(!password, "EP_TEST_USER_PASSWORD missing.");

    const tag = Date.now().toString(36).slice(-5).toUpperCase();
    const supplierCode = `E2EGATE-${tag}`;

    await signIn(page, DEMO_USERS.proc, password);
    await page.goto("/procurement");
    await expectWorkspaceShell(page);
    await resetBranchScope(page);

    await page.getByLabel("Supplier Code", { exact: true }).fill(supplierCode);
    await page
      .getByLabel("Supplier Name", { exact: true })
      .fill(`E2E Gate Supplier ${tag}`);
    await page.getByLabel("Lead Time (Days)", { exact: true }).fill("1");
    await page.getByRole("button", { name: "Create Supplier" }).click();
    await expect(page.getByText(supplierCode, { exact: true }).first()).toBeVisible();

    // Submit immediately so the peer can reject it.
    await selectByText(page.getByLabel("Supplier", { exact: true }).last(), supplierCode);
    await selectByText(page.getByLabel("Destination Branch", { exact: true }), "BR-NYC");
    await selectByText(page.getByLabel("SKU", { exact: true }).last(), "SKU-ESP-001");
    await page.getByLabel("Ordered Quantity", { exact: true }).fill("1");
    await page.getByLabel("Unit Cost", { exact: true }).fill("2450");
    await page.getByRole("button", { name: "Create & Submit Order" }).click();

    let card = poCardFor(page, supplierCode);
    await expect(card).toBeVisible();
    await expect(card).toContainText("PENDING_APPROVAL");

    await signOut(page);
    await signIn(page, DEMO_USERS.approver, password);
    await page.goto("/procurement");
    await expectWorkspaceShell(page);
    await resetBranchScope(page);
    card = poCardFor(page, supplierCode);
    await submitCardAction(
      page,
      card,
      "Reject Order",
      "Rejection Reason",
      `E2E rejection ${tag}`,
    );
    await expect(card).toContainText("REJECTED");

    // Creator cancels a second draft with a reason.
    await signOut(page);
    await signIn(page, DEMO_USERS.proc, password);
    await page.goto("/procurement");
    await expectWorkspaceShell(page);
    await resetBranchScope(page);
    await selectByText(page.getByLabel("Supplier", { exact: true }).last(), supplierCode);
    await selectByText(page.getByLabel("Destination Branch", { exact: true }), "BR-NYC");
    await selectByText(page.getByLabel("SKU", { exact: true }).last(), "SKU-ESP-001");
    await page.getByLabel("Ordered Quantity", { exact: true }).fill("1");
    await page.getByLabel("Unit Cost", { exact: true }).fill("2450");
    await page.getByRole("button", { name: "Create Purchase Order" }).click();

    const cancelTag = `${tag}C`;
    await page
      .getByLabel("Supplier Code", { exact: true })
      .fill(`${supplierCode}-${cancelTag}`);
    await page
      .getByLabel("Supplier Name", { exact: true })
      .fill(`E2E Cancel Supplier ${tag}`);
    await page.getByLabel("Lead Time (Days)", { exact: true }).fill("1");
    await page.getByRole("button", { name: "Create Supplier" }).click();

    await selectByText(
      page.getByLabel("Supplier", { exact: true }).last(),
      `${supplierCode}-${cancelTag}`,
    );
    await selectByText(page.getByLabel("Destination Branch", { exact: true }), "BR-NYC");
    await selectByText(page.getByLabel("SKU", { exact: true }).last(), "SKU-ESP-001");
    await page.getByLabel("Ordered Quantity", { exact: true }).fill("1");
    await page.getByLabel("Unit Cost", { exact: true }).fill("2450");
    await page.getByRole("button", { name: "Create Purchase Order" }).click();

    card = poCardFor(page, `${supplierCode}-${cancelTag}`);
    await expect(card).toBeVisible();
    await submitCardAction(
      page,
      card,
      "Cancel Order",
      "Cancellation Reason",
      `E2E cancellation ${tag}`,
    );
    await expect(card).toContainText("CANCELLED");
  });

  test("role gates: sales_staff is denied, read_only_analyst is read-only, and the status filter applies", async ({
    page,
  }) => {
    test.skip(!isPublicConfigured(), "Hosted Supabase configuration missing.");
    const password = (process.env.EP_TEST_USER_PASSWORD ?? "").trim();
    test.skip(!password, "EP_TEST_USER_PASSWORD missing.");

    await signIn(page, DEMO_USERS.sales, password);
    await page.goto("/procurement");
    await expect(page.getByText(/Access Denied/)).toBeVisible();
    await signOut(page);

    await signIn(page, DEMO_USERS.analyst, password);
    await page.goto("/procurement");
    await expectWorkspaceHeading(page);
    await expect(
      page.getByText("Purchase Orders", { exact: true }).first(),
    ).toBeVisible();
    await resetBranchScope(page);

    for (const buttonName of [
      "Create Supplier",
      "Save Supplier Cost",
      "Create Purchase Order",
      "Create & Submit Order",
      "Submit Order",
      "Approve Order",
      "Reject Order",
      "Cancel Order",
      "Record Goods Receipt",
    ]) {
      await expect(
        page.getByRole("button", { name: buttonName }),
        `${buttonName} must be hidden from read_only_analyst`,
      ).toHaveCount(0);
    }

    const statusFilter = page.getByLabel("Status Filter", { exact: true });
    await statusFilter.selectOption("PENDING_APPROVAL");
    await page.getByRole("button", { name: "Filter" }).click();
    await expect(statusFilter).toHaveValue("PENDING_APPROVAL");
  });
});
