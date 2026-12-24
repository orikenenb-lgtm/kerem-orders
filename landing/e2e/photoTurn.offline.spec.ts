import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { staffAccessFor } from "./mockInventory";
import { mockSupabase, newShop, PROFILE, seedSession } from "./mockSupabase";

// The two screens where the manager turns a photo. What he sees (the plain photo, turned clockwise by CSS) must be what
// the shop shows (the proxy turns the saved number counter-clockwise, lib/images.ts): the two angles add up to a circle.

const LINK = "https://api.rivhit.co.il/online/FileService.svc/getItemPic/512481045/";
type Row = { id: string; name: string; picture_link: string; rotation_override: number | null; orient_human_ok: boolean };

async function open(browser: Browser, baseURL: string | undefined, rows: Row[], proxyDead = false) {
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1200, height: 900 }, locale: "he-IL", baseURL });
  await mockSupabase(context, { rocket: true, shop: newShop({ profile: { ...PROFILE, role: "manager" }, staff: { ...staffAccessFor("owner") } }) });
  await seedSession(context, {});
  const saved: Record<string, unknown>[] = [], asked: string[] = [], server = { refuses: false };
  await context.route(/\/rest\/v1\/products/, (r) => {
    const url = new URL(r.request().url()), id = url.searchParams.get("id")?.replace("eq.", "");
    if (r.request().method() === "PATCH" && server.refuses) return r.fulfill({ status: 400, json: { message: "canceling statement due to statement timeout" } });
    if (r.request().method() === "PATCH") { const body = r.request().postDataJSON(); saved.push(body); Object.assign(rows.find((x) => x.id === id)!, body); return r.fulfill({ json: [{ id }] }); }
    asked.push(url.search);
    return r.fulfill({ json: rows, headers: { "content-range": `0-${rows.length - 1}/${rows.length}` } });
  });
  if (proxyDead) await context.route(/functions\/v1\/rivhit-img/, (r) => r.fulfill({ status: 546, body: "" }));
  const page = await context.newPage();
  return { context, page, saved, asked, server };
}
const card = (page: Page, r: Row) => page.getByText(r.name, { exact: true }).locator("xpath=..");
/** How far his photo is turned clockwise on this screen. */
const seen = async (page: Page, r: Row) => Number(/rotate\((-?\d+)deg\)/.exec((await card(page, r).locator("img").getAttribute("style")) ?? "")?.[1] ?? 0);
const inShop = (r: Row) => (360 - (r.rotation_override ?? 0)) % 360;
/** The button that turns what he sees by so much, clockwise. */
const turn = (page: Page, r: Row, screen: string, deg: number) => card(page, r).getByRole("button", { name: screen === "fix-images" ? { 90: "↻90", 180: "180", 270: "↺90" }[deg]! : `↻ ${deg}°`, exact: true });
const row = (n: number, rotation_override: number | null): Row => ({ id: `t${n}`, name: `צעצוע ${n}`, picture_link: `${LINK}photo${n}`, rotation_override, orient_human_ok: false });

for (const screen of ["images-review", "fix-images"]) {
  test(`${screen}: the photo stands in the shop as the manager saw it when he saved`, async ({ browser, baseURL }) => {
    const rows = [row(0, null), row(90, 90), row(180, 180), row(270, 270)];
    const { context, page, saved, asked } = await open(browser, baseURL, rows);
    await page.goto(`admin/${screen}/`);
    for (const r of rows) { await expect(turn(page, r, screen, 90)).toBeEnabled(); expect(await seen(page, r), `saved ${r.rotation_override}`).toBe(inShop(r)); }
    for (const r of rows) for (const press of [90, 270, 180]) {
      // From how he sees it. As a fixed angle, "↻ 90°" turned a photo that was put right before to the left.
      const now = ((await seen(page, r)) + press) % 360;
      await turn(page, r, screen, press).click();
      expect(await seen(page, r), `${r.name}: ${press} more`).toBe(now);
      const n = saved.length;
      await card(page, r).getByRole("button", { name: /^שמירה/ }).click();
      await expect.poll(() => saved.length).toBe(n + 1);
      expect(inShop(r), `${r.name}: he saw ${now}, ${JSON.stringify(saved.at(-1))} was saved`).toBe(now);
      await expect(turn(page, r, screen, 90)).toBeEnabled();
    }
    const lists = asked.map(decodeURIComponent).filter((q) => q.includes("select=id,name,")); // not the counters
    expect(lists.length).toBeGreaterThan(0);
    for (const q of lists) expect(q, "uploaded photos are upright and never turned").toContain("picture_link=not.like.%/product-photos/%");
    await context.close();
  });

  test(`${screen}: a photo that stands right goes back to how it stood, and a save that fails keeps his turn`, async ({ browser, baseURL }) => {
    const r = row(1, 180);
    const { context, page, saved, server } = await open(browser, baseURL, [r]);
    await page.goto(`admin/${screen}/`);
    const save = card(page, r).getByRole("button", { name: /^שמירה/ });
    await expect(turn(page, r, screen, 90)).toBeEnabled();
    await turn(page, r, screen, 90).click();
    expect(await seen(page, r)).toBe(270);
    await card(page, r).getByRole("button", { name: screen === "fix-images" ? "איפוס" : "כמו עכשיו" }).click(); // not upside down
    expect(await seen(page, r)).toBe(180);
    await expect(save).toHaveCount(0);

    await turn(page, r, screen, 270).click();
    server.refuses = true;
    await save.click();
    await expect(page.getByRole("alert").filter({ hasText: "נכשלה, נסו שוב." })).toBeInViewport();
    await expect(page.getByRole("alert").filter({ hasText: `״${r.name}״: ` })).toBeVisible(); // he may be some photos further down by now
    await expect(save).toBeEnabled();
    expect(await seen(page, r)).toBe(90);
    server.refuses = false;
    await save.click();
    await expect(card(page, r)).toContainText(screen === "fix-images" ? "✓ נבדק" : "✓ נשמר");
    expect([saved.length, inShop(r)]).toEqual([1, 90]);
    await context.close();
  });

  test(`${screen}: the proxy is dead and only the original comes: nobody can save an angle`, async ({ browser, baseURL }) => {
    const { context, page, saved } = await open(browser, baseURL, [row(1, 90)], true);
    await page.goto(`admin/${screen}/`);
    await expect(page.getByText("לא ניתן לבדוק את התמונה כי היא לא נטענה.")).toBeVisible({ timeout: 20_000 });
    for (const b of await page.getByRole("button", { name: /90/ }).all()) await expect(b).toBeDisabled();
    expect(saved).toEqual([]);
    await context.close();
  });
}
