import { LANGUAGES } from "../packages/engine/src/shared/i18n/languages.ts";
import { expect, test } from "./support/test.ts";

test.use({ viewport: { width: 390, height: 844 } });

test("fits Settings' buttons and history names on a phone", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const names = ["en.wikipedia.org", "news.ycombinator.com"];
    localStorage.setItem("girici:history", JSON.stringify(names.map((name) => ({ name, t: Date.now() }))));
  });
  await page.goto("/settings");
  await expect(page.getByText("news.ycombinator.com")).toBeVisible();
  const overflows = (selector: string) =>
    page
      .locator(selector)
      .evaluateAll((elements) =>
        elements
          .filter((element) => element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight)
          .map((element) => element.textContent?.trim()),
      );
  expect(await overflows("button:text-is('Clear all')")).toEqual([]);
  for (const name of ["en.wikipedia.org", "news.ycombinator.com"]) {
    expect(await overflows(`:text-is('${name}')`), name).toEqual([]);
  }
});

test("fits the signed-in menu on a narrow phone in every language", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  // The menu only reads the state, so no sign-in is spent on it.
  await page.route("**/_g/auth/state", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), authed: true } });
  });
  await page.goto("/");
  for (const { code } of LANGUAGES) {
    await page.evaluate((lang) => localStorage.setItem("girici:settings", JSON.stringify({ lang })), code);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", code);
    await expect(page.locator("header nav a")).toHaveCount(4);
    const { overflow, gap } = await page.evaluate(() => {
      const nav = document.querySelector("header nav")!.getBoundingClientRect();
      const brand = document.querySelector("header .brand > *")!.getBoundingClientRect();
      return {
        overflow: Math.max(nav.right - innerWidth, -nav.left),
        gap: Math.max(nav.left - brand.right, brand.left - nav.right),
      };
    });
    expect(overflow, code).toBeLessThanOrEqual(0);
    expect(gap, code).toBeGreaterThanOrEqual(0);
  }
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("leaves out the keyboard hints", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "only Chromium emulates a coarse pointer");
    await page.goto("/");
    await expect(page.getByLabel("URL or search")).toBeVisible();
    await expect(page.getByText("↑↓ navigate")).toBeHidden();
  });
});
