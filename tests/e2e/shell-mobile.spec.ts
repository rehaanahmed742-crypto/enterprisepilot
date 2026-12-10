import { expect, test } from "@playwright/test";
import { isPlaceholderValue } from "../../scripts/env-loader.mjs";
import { getPublicSupabaseConfig } from "../../src/lib/supabase/config";

const publicConfig = getPublicSupabaseConfig();
const testUserPassword = process.env.EP_TEST_USER_PASSWORD?.trim();

function requireConfiguredTestPassword(): string {
  if (!testUserPassword || isPlaceholderValue(testUserPassword)) {
    throw new Error(
      "Supabase public config is active, but EP_TEST_USER_PASSWORD is missing or placeholder in .env.local.",
    );
  }
  return testUserPassword;
}

test.describe("Stage 05 Mobile Auth & Shell Checks", () => {
  test("mobile unauthenticated visit redirects to /login cleanly without horizontal overflow", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole("button", { name: "Open navigation menu" })).toHaveCount(
      0,
    );
    await expect(page.getByLabel("Work email")).toBeVisible();

    const hasOverflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > window.innerWidth;
    });
    expect(hasOverflow).toBe(false);
  });

  test("authenticated mobile navigation opens, switches branches, navigates, and signs out", async ({
    page,
  }) => {
    test.skip(
      !publicConfig.configured,
      "Hosted Supabase public configuration is absent in .env.local",
    );
    const password = requireConfiguredTestPassword();

    await page.goto("/login");
    await page.getByLabel("Work email").fill("admin.primary@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    const menuTrigger = page.getByRole("button", { name: "Open navigation menu" });
    await expect(menuTrigger).toBeVisible();

    await menuTrigger.click();
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await drawer.getByRole("button", { name: "Close" }).click();
    await expect(drawer).toBeHidden();

    await menuTrigger.click();
    await expect(drawer).toBeVisible();

    const branchSelect = drawer.getByLabel("Active branch scope");
    const bknOpt = await branchSelect
      .locator("option", { hasText: "BR-BKN" })
      .getAttribute("value");
    await branchSelect.selectOption(bknOpt!);
    await expect(branchSelect).toHaveValue(bknOpt!);

    await drawer.getByRole("link", { name: "Inventory", exact: true }).click();
    await expect(page).toHaveURL("/inventory");
    await expect(drawer).toBeHidden();
    await expect(
      page.getByRole("heading", { name: /Inventory & Catalog Control/ }),
    ).toBeVisible();
    await expect(page.locator("main")).toContainText("Brooklyn Warehouse");

    const hasOverflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > window.innerWidth;
    });
    expect(hasOverflow).toBe(false);

    await menuTrigger.click();
    await drawer.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
  });

  test("mobile sales_staff drawer hides restricted links and enforces route denial", async ({
    page,
  }) => {
    test.skip(
      !publicConfig.configured,
      "Hosted Supabase public configuration is absent in .env.local",
    );
    const password = requireConfiguredTestPassword();

    await page.goto("/login");
    await page.getByLabel("Work email").fill("sales.nyc@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await page.getByRole("button", { name: "Open navigation menu" }).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByLabel("Active branch scope")).toHaveCount(0);
    await expect(drawer.getByRole("link", { name: "Transfers" })).toHaveCount(0);
    await expect(drawer.getByRole("link", { name: "Activity" })).toHaveCount(0);

    await page.goto("/transfers");
    await expect(page.getByText(/Access Denied/)).toBeVisible();
  });
});
