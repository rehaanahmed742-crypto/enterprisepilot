import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import {
  inspectDbUrlMetadata,
  isPlaceholderValue,
  resolveServiceRoleKey,
} from "../../scripts/env-loader.mjs";
import {
  ensureAuthUser,
  ensureBranch,
  ensureMembershipWithBranches,
  ensureOrganization,
} from "../../scripts/supabase-admin-helpers.mjs";
import { getPublicSupabaseConfig } from "../../src/lib/supabase/config";
import type { Database } from "../../src/types/database";

const publicConfig = getPublicSupabaseConfig();
const testUserPassword = process.env.EP_TEST_USER_PASSWORD?.trim();
const serviceRoleKey = resolveServiceRoleKey();
const dbUrl = process.env.SUPABASE_DB_URL?.trim();

function requireConfiguredTestPassword(): string {
  if (!testUserPassword || isPlaceholderValue(testUserPassword)) {
    throw new Error(
      "Supabase public config is active, but EP_TEST_USER_PASSWORD is missing or placeholder in .env.local.",
    );
  }
  return testUserPassword;
}

const ALL_APP_ROUTES = [
  { label: "Overview", href: "/" },
  { label: "Inventory", href: "/inventory" },
  { label: "Transfers", href: "/transfers" },
  { label: "Procurement", href: "/procurement" },
  { label: "Sales", href: "/sales" },
  { label: "Intelligence", href: "/intelligence" },
  { label: "Approvals", href: "/approvals" },
  { label: "Activity", href: "/activity" },
  { label: "Settings", href: "/settings" },
] as const;

test.describe("Stage 05 Desktop Auth & Shell Security Checks", () => {
  test("every protected route denies unauthenticated access and coerces unsafe redirect targets", async ({
    page,
  }) => {
    for (const route of ALL_APP_ROUTES) {
      await page.goto(route.href);
      await expect(page).toHaveURL(/\/login/);
      await expect(
        page.getByRole("navigation", { name: "Primary navigation" }),
      ).toHaveCount(0);
    }

    for (const unsafeNext of [
      "//evil.example",
      "https://evil.example/phish",
      "/\\evil.example",
      "/%2f%2fevil.example",
      "/%5cevil.example",
      "/login?next=/settings",
    ]) {
      await page.goto(`/login?next=${encodeURIComponent(unsafeNext)}`);
      await expect(page).toHaveURL(/^http:\/\/127\.0\.0\.1:\d+\/login/);
      await expect(page.locator('input[name="next"]')).toHaveValue("/");
    }

    await page.context().addCookies([
      {
        name: "sb-invalid-auth-token",
        value: "expired-or-tampered-jwt",
        domain: "127.0.0.1",
        path: "/",
      },
    ]);
    await page.goto("/settings");
    await expect(page).toHaveURL(/\/login/);
    if (publicConfig.configured) {
      await expect(page).toHaveURL(/reason=session_expired/);
      await expect(page.getByText(/session expired/i)).toBeVisible();
    }
  });

  test("keyboard navigation reaches login fields reliably", async ({ page }) => {
    await page.goto("/login");
    await page.keyboard.press("Tab");
    const emailInput = page.getByLabel("Work email");
    if (publicConfig.configured) {
      await expect(emailInput).toBeFocused();
    } else {
      await expect(emailInput).toBeDisabled();
    }
  });

  test("authenticated org_admin traverses routes, switches branches across reloads, and handles mid-session expiry", async ({
    page,
  }) => {
    test.skip(
      !publicConfig.configured,
      "Hosted Supabase public configuration is absent in .env.local",
    );
    if (!publicConfig.configured) return;
    const password = requireConfiguredTestPassword();

    await page.goto("/login?next=/inventory");
    await page.getByLabel("Work email").fill("admin.primary@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/inventory");

    const branchSelect = page.getByLabel("Active branch scope").first();
    await expect(branchSelect).toBeVisible();
    // Branch scope is persisted server-side, so earlier tests may leave a
    // specific branch selected. Reset it before checking cross-reload behavior.
    if ((await branchSelect.inputValue()) !== "all") {
      await branchSelect.selectOption("all");
    }
    await expect(branchSelect).toHaveValue("all");

    const bknOptionValue = await branchSelect
      .locator("option", { hasText: "BR-BKN" })
      .getAttribute("value");
    expect(bknOptionValue).toBeTruthy();

    await branchSelect.selectOption(bknOptionValue!);
    await expect(page.locator("header").first()).toContainText("BR-BKN");
    await page.reload();
    await expect(page.getByLabel("Active branch scope").first()).toHaveValue(
      bknOptionValue!,
    );
    await expect(page.locator("main")).toContainText("Brooklyn Warehouse");

    await page.getByLabel("Active branch scope").first().selectOption("all");
    await expect(page.getByLabel("Active branch scope").first()).toHaveValue("all");

    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    for (const item of ALL_APP_ROUTES) {
      await nav.getByRole("link", { name: item.label, exact: true }).click();
      await expect(page).toHaveURL(item.href);

      const activeLink = nav.getByRole("link", { name: item.label, exact: true });
      await expect(activeLink).toHaveAttribute("aria-current", "page");

      if (item.href !== "/" && item.href !== "/settings") {
        const headingByHref: Record<string, RegExp> = {
          "/inventory": /Inventory & Catalog Control/,
          "/transfers": /Inter-Branch Transfers/,
          "/sales": /Sales & Returns/,
          "/procurement": /Procurement & Supplier Control/,
          "/intelligence": /Intelligence & Bounded AI/,
          "/approvals": /Approvals & Proposals/,
          "/activity": /Audit Activity/,
        };
        const headingPattern = headingByHref[item.href];
        await expect(
          page.getByRole("heading", {
            name: headingPattern ?? /EnterprisePilot|Overview/,
          }),
        ).toBeVisible();
      }
    }

    await expect(page.getByText("Organization Branches (3)")).toBeVisible();
    await expect(page.getByText("Organization Memberships")).toBeVisible();

    await page.goto("/");
    await page.keyboard.press("Tab");
    const skipLink = page.getByRole("link", { name: "Skip to main content" });
    await expect(skipLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL("/#main-content");

    // Simulate expired/corrupted session mid-session
    await page.context().clearCookies();
    await page.context().addCookies([
      {
        name: "sb-expired-session",
        value: "expired.jwt.payload",
        domain: "127.0.0.1",
        path: "/",
      },
    ]);
    await page.goto("/inventory");
    await expect(page).toHaveURL(/\/login\?next=%2Finventory&reason=session_expired/);
    await expect(page.getByText(/session expired/i)).toBeVisible();
  });

  test("switching users across organizations leaves zero cached org or branch context", async ({
    page,
  }) => {
    test.skip(
      !publicConfig.configured,
      "Hosted Supabase public configuration is absent in .env.local",
    );
    if (!publicConfig.configured) return;
    const password = requireConfiguredTestPassword();

    await page.goto("/login");
    await page.getByLabel("Work email").fill("admin.primary@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    const branchSelect = page.getByLabel("Active branch scope").first();
    const bknVal = await branchSelect
      .locator("option", { hasText: "BR-BKN" })
      .getAttribute("value");
    await branchSelect.selectOption(bknVal!);
    await page.goto("/settings");
    await expect(page.locator("main")).toContainText("Northstar Retail Group (Demo)");

    await page.getByRole("button", { name: "Sign out" }).first().click();
    await expect(page).toHaveURL(/\/login/);

    await page.goBack();
    await expect(page).toHaveURL(/\/login/);

    // Sign in as Org B admin and ensure zero Org A context/cookies leak
    await page.getByLabel("Work email").fill("admin.orgb@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/settings");
    await page.goto("/");
    await expect(page).toHaveURL("/");

    await expect(page.locator("main")).toContainText(
      "Beacon Crest Supply (Demo Isolation)",
    );
    await expect(page.locator("body")).not.toContainText("Northstar Retail Group");
    await expect(page.locator("body")).not.toContainText("BR-NYC");
    await expect(page.locator("body")).not.toContainText("BR-BKN");

    await page.goto("/settings");
    await expect(page.getByText("Organization Branches (1)")).toBeVisible();
    await expect(page.locator("main")).toContainText("BR-ORD");

    // Sole org_admin in Org B cannot demote self via Settings membership control
    await page.getByLabel("Role").selectOption("read_only_analyst");
    await page.getByRole("button", { name: "Update membership" }).click();
    await expect(
      page.locator('[role="alert"]:not(#__next-route-announcer__)'),
    ).toContainText("at least one active organization administrator");
  });

  test("single-branch and multi-branch sales_staff enforce route and selector boundaries", async ({
    page,
  }) => {
    test.skip(
      !publicConfig.configured,
      "Hosted Supabase public configuration is absent in .env.local",
    );
    if (!publicConfig.configured) return;
    const password = requireConfiguredTestPassword();

    // Single-branch sales_staff hides branch dropdown and blocks restricted routes
    await page.goto("/login");
    await page.getByLabel("Work email").fill("sales.nyc@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await expect(page.getByLabel("Active branch scope")).toHaveCount(0);
    await expect(page.getByText("BR-NYC · Manhattan Flagship").first()).toBeVisible();

    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await expect(nav.getByRole("link", { name: "Transfers" })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Procurement" })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Approvals" })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Activity" })).toHaveCount(0);

    await page.goto("/inventory");
    await expect(
      page.getByRole("heading", { name: /Inventory & Catalog Control/ }),
    ).toBeVisible();
    await page.goto("/sales");
    await expect(page.getByRole("heading", { name: /Sales & Returns/ })).toBeVisible();
    await page.goto("/intelligence");
    await expect(
      page.getByRole("heading", { name: /Intelligence & Bounded AI/ }),
    ).toBeVisible();

    for (const deniedPath of ["/transfers", "/procurement", "/approvals", "/activity"]) {
      await page.goto(deniedPath);
      await expect(page.getByText(/Access Denied/)).toBeVisible();
    }
    await page.getByRole("link", { name: "Return to Overview" }).click();
    await expect(page).toHaveURL("/");

    await page.goto("/settings");
    await expect(
      page.getByText("Membership & Branch Administration Restricted"),
    ).toBeVisible();

    await page.getByRole("button", { name: "Sign out" }).first().click();
    await expect(page).toHaveURL(/\/login/);

    // Multi-branch sales_staff sees only its 2 assigned branches (no "all" option)
    await page.getByLabel("Work email").fill("sales.multi@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    const multiSelect = page.getByLabel("Active branch scope").first();
    await expect(multiSelect).toBeVisible();
    await expect(multiSelect.locator('option[value="all"]')).toHaveCount(0);
    await expect(multiSelect.locator("option")).toHaveCount(2);
    const bknOpt = await multiSelect
      .locator("option", { hasText: "BR-BKN" })
      .getAttribute("value");
    await multiSelect.selectOption(bknOpt!);
    await page.reload();
    await expect(page.getByLabel("Active branch scope").first()).toHaveValue(bknOpt!);
  });

  test("mid-session membership deactivation renders Workspace Access Denied immediately", async ({
    page,
  }) => {
    test.skip(
      !publicConfig.configured,
      "Hosted Supabase public configuration is absent in .env.local",
    );
    if (!publicConfig.configured) return;
    const password = requireConfiguredTestPassword();
    if (!serviceRoleKey || !dbUrl) {
      throw new Error(
        "SUPABASE_SERVICE_ROLE_KEY and SUPABASE_DB_URL are required for disposable browser revocation checks.",
      );
    }
    const dbMeta = inspectDbUrlMetadata(dbUrl);
    if (!dbMeta.valid || dbMeta.isLocalHost || dbMeta.isTransactionPooler) {
      throw new Error("Invalid SUPABASE_DB_URL for disposable browser fixture cleanup.");
    }

    const runTag = randomUUID().slice(0, 8);
    const admin = createClient<Database>(publicConfig.url, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const createdOrgIds: string[] = [];
    const createdUserIds: string[] = [];

    try {
      const { organization } = await ensureOrganization(admin, {
        name: `E2E Revocation Org (${runTag})`,
        slug: `ep-test-e2e-${runTag}`,
        currencyCode: "USD",
        currencyMinorUnits: 2,
        timezone: "America/New_York",
      });
      createdOrgIds.push(organization.id);

      const { branch } = await ensureBranch(admin, {
        organizationId: organization.id,
        code: `E2E-${runTag}`,
        name: "E2E Branch",
      });

      const email = `ep-e2e-${runTag}@ep-test.enterprisepilot.test`;
      const { user } = await ensureAuthUser(admin, {
        email,
        password,
        fullName: `E2E Disposable User ${runTag}`,
        identityKind: "disposable_test",
        fixtureScope: `ep-test-e2e-${runTag}`,
      });
      createdUserIds.push(user.id);

      await ensureMembershipWithBranches(admin, {
        organizationId: organization.id,
        userId: user.id,
        role: "sales_staff",
        branchIds: [branch.id],
        isActive: true,
      });

      await page.goto("/login");
      await page.getByLabel("Work email").fill(email);
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL("/");

      // Deactivate membership mid-session while browser holds active cookies
      await ensureMembershipWithBranches(admin, {
        organizationId: organization.id,
        userId: user.id,
        role: "sales_staff",
        branchIds: [branch.id],
        isActive: false,
      });

      await page.goto("/inventory");
      await expect(page.getByText("Workspace Access Denied")).toBeVisible();
      await expect(page.getByText(/deactivated/i)).toBeVisible();
      await expect(
        page.getByRole("navigation", { name: "Primary navigation" }),
      ).toHaveCount(0);
      await page.getByRole("button", { name: "Sign out" }).click();
      await expect(page).toHaveURL(/\/login/);
    } finally {
      const sql = postgres(dbUrl, {
        ssl: "require",
        max: 1,
        connect_timeout: 15,
        prepare: false,
      });
      try {
        if (createdOrgIds.length > 0) {
          await sql.begin(async (tx) => {
            await tx`ALTER TABLE public.audit_logs DISABLE TRIGGER trg_audit_logs_immutable`;
            await tx`DELETE FROM public.audit_logs WHERE organization_id = ANY(${createdOrgIds}::uuid[])`;
            await tx`ALTER TABLE public.audit_logs ENABLE TRIGGER trg_audit_logs_immutable`;
            await tx`DELETE FROM public.member_branch_assignments WHERE organization_id = ANY(${createdOrgIds}::uuid[])`;
            await tx`DELETE FROM public.organization_memberships WHERE organization_id = ANY(${createdOrgIds}::uuid[])`;
            await tx`DELETE FROM public.branches WHERE organization_id = ANY(${createdOrgIds}::uuid[])`;
            await tx`DELETE FROM public.organizations WHERE id = ANY(${createdOrgIds}::uuid[])`;
          });
        }
      } finally {
        await sql.end({ timeout: 5 });
      }
      for (const uid of createdUserIds) {
        await admin.auth.admin.deleteUser(uid);
      }
    }
  });
});
