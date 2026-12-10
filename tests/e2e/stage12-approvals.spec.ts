import { expect, test, type Page } from "@playwright/test";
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
  requester: "admin.primary@demo.enterprisepilot.test",
  approver: "admin.peer@demo.enterprisepilot.test",
  sales: "sales.nyc@demo.enterprisepilot.test",
  analyst: "analyst.org@demo.enterprisepilot.test",
} as const;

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

/** Reads a real product UUID from the transfers workspace selector. */
async function readFirstProductId(page: Page): Promise<string> {
  await page.goto("/transfers");
  const productSelect = page.getByLabel("Product SKU", { exact: true });
  await expect(productSelect).toBeVisible();
  const value = await productSelect.locator("option").nth(1).getAttribute("value");
  if (!value) throw new Error("No product option available in transfers workspace.");
  return value;
}

async function branchOptionValue(
  page: Page,
  selectLabel: string,
  code: string,
): Promise<string> {
  const select = page.getByLabel(selectLabel, { exact: true });
  const value = await select.locator("option", { hasText: code }).getAttribute("value");
  if (!value) throw new Error(`Branch option ${code} not found for ${selectLabel}.`);
  return value;
}

function proposalCard(page: Page, rationale: string) {
  return page.getByTestId("proposal-card").filter({ hasText: rationale });
}

test.describe("Stage 12 proposals & approvals workflows", () => {
  test("requester creates a transfer proposal, peer approves it, and a second proposal is rejected with a reason", async ({
    page,
  }) => {
    test.skip(!isPublicConfigured(), "Hosted Supabase configuration missing.");
    const password = (process.env.EP_TEST_USER_PASSWORD ?? "").trim();
    test.skip(!password, "EP_TEST_USER_PASSWORD missing.");

    const tag = Date.now().toString(36).slice(-5).toUpperCase();

    await signIn(page, DEMO_USERS.requester, password);
    const productId = await readFirstProductId(page);

    await page.goto("/approvals");
    await expect(
      page.getByRole("heading", { name: "Approvals & Proposals" }),
    ).toBeVisible();
    await expect(page.getByText("Proposal Queue", { exact: true })).toBeVisible();

    const targetValue = await branchOptionValue(page, "Target Branch", "BR-NYC");
    const sourceValue = await branchOptionValue(page, "Source Branch", "BR-BKN");

    // First proposal: approved by a peer.
    const approveRationale = `E2E approve rationale ${tag}`;
    await page.getByLabel("Target Branch", { exact: true }).selectOption(targetValue);
    await page.getByLabel("Source Branch", { exact: true }).selectOption(sourceValue);
    await page.getByLabel("Payload (JSON)").fill(
      JSON.stringify({
        type: "TRANSFER_PROPOSAL",
        targetBranchId: targetValue,
        sourceBranchId: sourceValue,
        lines: [{ productId, quantity: 1 }],
        rationale: approveRationale,
        evidence: [],
      }),
    );
    await page.getByLabel("Rationale", { exact: true }).fill(approveRationale);
    await page.getByRole("button", { name: "Create Proposal" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Created proposal" }),
    ).toBeVisible();

    const ownCard = proposalCard(page, approveRationale);
    await expect(ownCard).toBeVisible();
    // Four-eyes: the requester cannot approve their own proposal.
    await expect(ownCard.getByText(/Four-eyes rule/)).toBeVisible();
    await expect(ownCard.getByRole("button", { name: "Approve Proposal" })).toHaveCount(
      0,
    );

    await signOut(page);
    await signIn(page, DEMO_USERS.approver, password);
    await page.goto("/approvals");

    const peerCard = proposalCard(page, approveRationale);
    await expect(peerCard).toBeVisible();
    await peerCard.getByRole("button", { name: "Approve Proposal" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Approved proposal" }),
    ).toBeVisible();
    await expect(
      proposalCard(page, approveRationale).getByText("APPROVED").first(),
    ).toBeVisible();

    // Second proposal: rejected with a required reason.
    await signOut(page);
    await signIn(page, DEMO_USERS.requester, password);
    await page.goto("/approvals");
    const rejectRationale = `E2E reject rationale ${tag}`;
    await page.getByLabel("Target Branch", { exact: true }).selectOption(targetValue);
    await page.getByLabel("Source Branch", { exact: true }).selectOption(sourceValue);
    await page.getByLabel("Payload (JSON)").fill(
      JSON.stringify({
        type: "TRANSFER_PROPOSAL",
        targetBranchId: targetValue,
        sourceBranchId: sourceValue,
        lines: [{ productId, quantity: 1 }],
        rationale: rejectRationale,
        evidence: [],
      }),
    );
    await page.getByLabel("Rationale", { exact: true }).fill(rejectRationale);
    await page.getByRole("button", { name: "Create Proposal" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Created proposal" }),
    ).toBeVisible();

    await signOut(page);
    await signIn(page, DEMO_USERS.approver, password);
    await page.goto("/approvals");
    const rejectCard = proposalCard(page, rejectRationale);
    await expect(rejectCard).toBeVisible();
    const rejectButton = rejectCard.getByRole("button", { name: "Reject Proposal" });
    await expect(rejectButton).toBeDisabled();
    await rejectCard.getByLabel("Rejection Reason").fill(`Out of scope ${tag}`);
    await rejectButton.click();
    await expect(
      page.getByRole("status").filter({ hasText: "Rejected proposal" }),
    ).toBeVisible();
    await expect(
      proposalCard(page, rejectRationale).getByText("REJECTED").first(),
    ).toBeVisible();
  });

  test("role gates: sales staff is denied, analyst reads the queue without action buttons", async ({
    page,
  }) => {
    test.skip(!isPublicConfigured(), "Hosted Supabase configuration missing.");
    const password = (process.env.EP_TEST_USER_PASSWORD ?? "").trim();
    test.skip(!password, "EP_TEST_USER_PASSWORD missing.");

    await signIn(page, DEMO_USERS.sales, password);
    await page.goto("/approvals");
    await expect(page.getByText(/Access Denied|not have access/i).first()).toBeVisible();

    await signOut(page);
    await signIn(page, DEMO_USERS.analyst, password);
    await page.goto("/approvals");
    await expect(
      page.getByRole("heading", { name: "Approvals & Proposals" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve Proposal" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Reject Proposal" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Execute Proposal" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save Proposal Edit" })).toHaveCount(0);

    await page.goto("/activity");
    await expect(page.getByRole("heading", { name: "Audit Activity" })).toBeVisible();
    await page.getByLabel("Action Filter").fill("proposal.");
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await expect(page).toHaveURL(/action=proposal/);
  });
});
