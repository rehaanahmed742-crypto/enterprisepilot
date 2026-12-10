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

test.describe("Stage 05 Shared Auth & Shell Checks", () => {
  test("health endpoint returns minimal liveness response without exposing config or DB claims", async ({
    request,
  }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);
    expect(res.headers()["cache-control"]).toContain("no-store");
    const body = await res.json();
    expect(body).toEqual({
      status: "ok",
      service: "enterprisepilot",
      mode: "liveness",
    });

    const apiProtected = await request.get("/api/protected-probe");
    expect(apiProtected.status()).toBe(publicConfig.configured ? 401 : 503);
    expect(apiProtected.headers()["cache-control"]).toContain("no-store");
  });

  test("unauthenticated request to / redirects to /login with accessible UI and zero console/overflow errors", async ({
    page,
  }, testInfo) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/");
    await expect(page).toHaveURL(/\/login/);
    await expect(
      page.getByText("Sign in to EnterprisePilot", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Work email")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();

    await expect(
      page.getByRole("navigation", { name: "Primary navigation" }),
    ).toHaveCount(0);
    await expect(page.getByText("Demo Org (Static Label)")).toHaveCount(0);

    if (!publicConfig.configured) {
      await expect(page.getByText("Supabase Setup Required")).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Sign-In Unavailable Until Configured" }),
      ).toBeDisabled();
    }

    const hasOverflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > window.innerWidth;
    });
    expect(hasOverflow, `Horizontal overflow on ${testInfo.project.name}`).toBe(false);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("invalid login feedback, valid login, /api/health interactive check, and logout work end-to-end", async ({
    page,
  }) => {
    test.skip(
      !publicConfig.configured,
      "Hosted Supabase public configuration is absent in .env.local (unconfigured mode active)",
    );
    const password = requireConfiguredTestPassword();

    await page.goto("/login");
    await page.getByLabel("Work email").fill("invalid.probe@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill("wrong-password-123");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(
      page.locator('[role="alert"]:not(#__next-route-announcer__)'),
    ).toContainText("Invalid email or password");
    await expect(page).toHaveURL(/\/login/);

    await page.getByLabel("Work email").fill("admin.primary@demo.enterprisepilot.test");
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    await expect(
      page.getByRole("heading", { name: "EnterprisePilot Operations Workbench" }),
    ).toBeVisible();
    await expect(
      page.locator("main").getByText("Northstar Retail Group (Demo)").first(),
    ).toBeVisible();

    await page.getByRole("button", { name: "Check /api/health" }).click();
    await expect(page.getByRole("status")).toContainText("Liveness OK");

    const menuTrigger = page.getByRole("button", { name: "Open navigation menu" });
    if (await menuTrigger.isVisible()) {
      await menuTrigger.click();
      const drawer = page.getByRole("dialog");
      await expect(drawer).toBeVisible();
      await drawer.getByRole("button", { name: "Sign out" }).click();
    } else {
      await page.getByRole("button", { name: "Sign out" }).first().click();
    }

    await expect(page).toHaveURL(/\/login/);
    await page.goto("/inventory");
    await expect(page).toHaveURL(/\/login/);
  });
});
