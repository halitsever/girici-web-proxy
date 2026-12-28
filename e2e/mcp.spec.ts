import { expect, INSTANCE, openThroughUi, signIn, test } from "./support/test.ts";

test("the admin makes a token in the menu's MCP page and an assistant reads a page with it", async ({
  page,
  playwright,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "shared admin write limit");
  await signIn(page, INSTANCE);
  await page.getByRole("link", { name: "MCP" }).click();
  await expect(page.getByRole("heading", { name: "MCP server" })).toBeVisible();
  await expect(page.getByText("The MCP server is off.")).toBeVisible();

  await page.getByRole("button", { name: "Create token" }).click();
  await expect(page.getByText("Enter your current password first.")).toBeVisible();
  await page.getByLabel("Current password").fill("e2e-password");
  await page.getByRole("button", { name: "Create token" }).click();
  await expect(page.getByText("It will not be shown again.")).toBeVisible();
  const token = (await page.getByText(/^girici_mcp_/).textContent())!;
  await expect(page.getByText(`Bearer ${token}`).first()).toBeVisible();

  // A context of its own, as an assistant has: no cookies and no service worker.
  const assistant = await playwright.request.newContext();
  const call = () =>
    assistant.post(`${INSTANCE}/_g/mcp`, {
      headers: { authorization: `Bearer ${token}` },
      data: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "open_page", arguments: { url: "https://site-a.test/" } },
      },
    });
  try {
    const answer = await (await call()).json();
    expect(answer.result.content[0].text).toContain("Site A");

    // The token is shown once: a reload keeps the server on and forgets the token.
    await page.reload();
    await expect(page.getByText("The MCP server is on")).toBeVisible();
    await expect(page.getByText(token)).toHaveCount(0);

    await page.getByLabel("Current password").fill("e2e-password");
    await page.getByRole("button", { name: "Turn off" }).click();
    await expect(page.getByText("The MCP server is off.")).toBeVisible();
    expect((await call()).status()).toBe(401);
  } finally {
    await assistant.dispose();
  }
});

test("a visitor who is not signed in sees no MCP page", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("link", { name: "MCP" })).toHaveCount(0);
  await page.goto("/mcp");
  await page.waitForURL(/\/_g\/login\?next=/);
});

test("a proxied site's own /mcp page stays the site's", async ({ page }) => {
  await openThroughUi(page, "https://site-a.test/");
  await page.evaluate(() => {
    location.href = "/mcp";
  });
  await page.waitForURL(/\/~\/https\/site-a\.test\/mcp$/);
});
