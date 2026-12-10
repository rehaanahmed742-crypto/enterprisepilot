import { expect, test } from "@playwright/test";

const OUT =
  "/storage/Projects/Antigravity projects/EnterprisePilot/docs/audit-screenshots-2026-12-10";
const routes: Array<[string, string]> = [
  ["/", "10-overview"],
  ["/inventory", "11-inventory"],
  ["/sales", "12-sales"],
  ["/transfers", "13-transfers"],
  ["/procurement", "14-procurement"],
  ["/approvals", "15-approvals"],
  ["/intelligence", "16-intelligence"],
  ["/activity", "17-activity"],
  ["/review", "18-review"],
  ["/settings", "19-settings"],
];

test("audit capture: sign in and screenshot every module", async ({ page }) => {
  test.setTimeout(600_000);
  const password = process.env.EP_TEST_USER_PASSWORD?.trim();
  test.skip(!password, "EP_TEST_USER_PASSWORD not configured in .env.local");
  const email =
    process.env.EP_TEST_USER_EMAIL?.trim() || "admin.primary@demo.enterprisepilot.test";

  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));

  await page.goto("/login");
  await page.getByLabel("Work email").fill("invalid.probe@demo.enterprisepilot.test");
  await page.getByLabel("Password").fill("wrong-password-123");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.locator('[role="alert"]:not(#__next-route-announcer__)'),
  ).toContainText("Invalid email or password");
  await page.screenshot({ path: `${OUT}/04-login-invalid-attempt.png` });

  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(password as string);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(?!login)/, { timeout: 30_000 });

  const summary: Record<string, unknown> = {};
  for (const [route, name] of routes) {
    const t0 = Date.now();
    try {
      await page.goto(route, { waitUntil: "domcontentloaded" });
      await page
        .getByRole("heading")
        .first()
        .waitFor({ timeout: 15_000 })
        .catch(() => {});
      await page.waitForTimeout(800);
      const heading = (
        (await page
          .locator("h1")
          .first()
          .textContent()
          .catch(() => "")) || ""
      ).trim();
      const textLen = (await page.locator("body").innerText()).length;
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      summary[route] = {
        heading: heading.slice(0, 140),
        ms: Date.now() - t0,
        textLen,
        overflow,
        url: page.url(),
      };
      await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
    } catch (e) {
      summary[route] = { error: String(e).slice(0, 300), url: page.url() };
    }
  }

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/20-overview-dark.png`, fullPage: true });
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(800);
  summary._mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  await page.screenshot({ path: `${OUT}/21-overview-mobile.png`, fullPage: true });
  summary._consoleErrors = errors.slice(0, 30);
  console.log("AUDIT_SUMMARY " + JSON.stringify(summary));
  expect(errors).toEqual([]);
});
