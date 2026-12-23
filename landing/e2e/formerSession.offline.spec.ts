import { expect, test, type Browser, type Page } from "@playwright/test";
import { FORMER_REF } from "../lib/supabaseUrl";
import { mockSupabase, ORDER, PRODUCTS, SEEDED_CART, SESSION } from "./mockSupabase";

// The database moved to another project: whoever was signed in stays signed in (adoptFormerSession in
// lib/supabaseUrl.ts). The sign-in library is the real one, only the server's answers are ours.
test.skip(!FORMER_REF, "the site has no former project");

const OLD_KEY = `sb-${FORMER_REF}-auth-token`;
const OLD_SESSION = { ...SESSION, access_token: "of-the-old-project", refresh_token: "copied" };

/** A phone that keeps `stored` under the old project's name. The new server answers every renewal with `status`. */
async function phone(browser: Browser, baseURL: string | undefined, stored: string, status = 200) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "he-IL", baseURL });
  await mockSupabase(context);
  const renewed: unknown[] = [], tokens = new Set<string>(), visited: string[] = [];
  await context.route(/\/auth\/v1\/token\?grant_type=refresh_token/, (route) => {
    renewed.push(route.request().postDataJSON());
    return route.fulfill({ status, json: status === 200 ? { ...SESSION, access_token: "of-the-new-project", refresh_token: "next" } : { code: "refresh_token_not_found", message: "Invalid Refresh Token" } });
  });
  context.on("request", (r) => { if (r.url().includes("/rest/v1/")) tokens.add(r.headers().authorization ?? ""); });
  // Written once and before the site runs, not again on every page load.
  const page = await context.newPage();
  await page.goto("manifest.json");
  await page.evaluate(([key, value, cart]) => { localStorage.setItem(key, value); localStorage.setItem("kt_cart_v2", cart); }, [OLD_KEY, stored, JSON.stringify(SEEDED_CART)]);
  page.on("framenavigated", (f) => { if (f === page.mainFrame()) visited.push(new URL(f.url()).pathname); });
  return { context, page, renewed, tokens, visited };
}
const sessions = (page: Page) => page.evaluate(() => Object.entries(localStorage).filter(([k]) => /^sb-.*-auth-token$/.test(k)).map(([k, v]) => ({ key: k, token: (JSON.parse(v) as { refresh_token: string }).refresh_token })));
const main = (page: Page, text: string) => page.locator("#main-content").getByText(text).first();
const ORDER_NO = `#${ORDER.id.slice(0, 8)}`;

for (const [path, seen] of [["catalog/", PRODUCTS[0].name], ["account/", ORDER_NO], ["login/", PRODUCTS[0].name]]) {
  test(`${path}: still signed in, with one renewal`, async ({ browser, baseURL }) => {
    const p = await phone(browser, baseURL, JSON.stringify(OLD_SESSION));
    await p.page.goto(path);
    await expect(main(p.page, seen)).toBeVisible({ timeout: 15_000 });
    if (path !== "login/") expect(p.visited.join(" ")).not.toContain("login");
    await p.page.reload();
    await expect(main(p.page, path === "account/" ? ORDER_NO : PRODUCTS[0].name)).toBeVisible();
    expect(p.renewed).toEqual([{ refresh_token: "copied" }]);
    expect([...p.tokens].join(" ")).toContain("of-the-new-project");
    expect([...p.tokens].join(" "), "the new project refuses this one").not.toContain("of-the-old-project");
    expect(await sessions(p.page)).toEqual([{ key: expect.not.stringContaining(FORMER_REF!), token: "next" }]);
    expect(await p.page.evaluate(() => localStorage.getItem("kt_cart_v2"))).toContain('"p1"');
    await p.context.close();
  });
}

test("the server refuses the session: the sign-in screen, once", async ({ browser, baseURL }) => {
  const p = await phone(browser, baseURL, JSON.stringify(OLD_SESSION), 400);
  await p.page.goto("account/");
  await expect(p.page.locator("#login-password")).toBeVisible({ timeout: 15_000 });
  await p.page.waitForTimeout(2000);
  expect(p.renewed).toHaveLength(1);
  expect(p.visited.filter((v, i) => v !== p.visited[i - 1]).map((v) => v.split("/").at(-2))).toEqual(["account", "login"]);
  expect(await sessions(p.page)).toEqual([]);
  await p.context.close();
});

test("a broken value: the sign-in screen, and nothing of it stays", async ({ browser, baseURL }) => {
  const p = await phone(browser, baseURL, "{");
  await p.page.goto("account/");
  await expect(p.page.locator("#login-password")).toBeVisible({ timeout: 15_000 });
  expect(p.renewed).toHaveLength(0);
  expect(await p.page.evaluate((key) => localStorage.getItem(key), OLD_KEY)).toBeNull();
  await p.context.close();
});

test("two tabs at the same moment: both stay signed in", async ({ browser, baseURL }) => {
  const p = await phone(browser, baseURL, JSON.stringify(OLD_SESSION));
  const second = await p.context.newPage();
  await Promise.all([p.page.goto("account/"), second.goto("account/")]);
  for (const tab of [p.page, second]) await expect(main(tab, ORDER_NO)).toBeVisible({ timeout: 15_000 });
  expect(p.renewed.length).toBeLessThanOrEqual(2);
  expect(await sessions(second)).toEqual([{ key: expect.not.stringContaining(FORMER_REF!), token: "next" }]);
  await p.context.close();
});
