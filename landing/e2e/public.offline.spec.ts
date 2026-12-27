import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, expect, test, type Browser, type BrowserContext, type Locator, type Page, type Route } from "@playwright/test";
import { mockSupabase, newShop, PRODUCTS, PROFILE, seedSession, type Shop } from "./mockSupabase";

// What is open to everybody (the home page, /view, /prices, the list that was made for one customer) and what stands
// around every page: the header with the staff's update button, the footer, the window with one product, the paper.
// OFFLINE. Every test here is something that a visitor met on the live site on 24.12.2026.

const PHONE = { viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
const SMALL = { ...PHONE, viewport: { width: 320, height: 640 } };
const COMPUTER = { viewport: { width: 1366, height: 768 } };
const DEVICES = [["phone", PHONE], ["computer", COMPUTER]] as const;
const IGNORED = /favicon|manifest|Failed to load resource/i;

type Product = Shop["products"][number];
const SHAPES = ["wide", "square", "tall"];
const BIG = "מוצרים לקיץ";
/** 300 products in 20 categories and 100 in a big one, by name in this order. Every fifth name is long, so the cards are
 *  not equally high; every tenth has no photo. */
const LIST: Product[] = Array.from({ length: 400 }, (_, i) => ({
  ...PRODUCTS[0], id: `n${i}`, name: `צעצוע ${String(i).padStart(3, "0")} ${i === 137 ? "סביבון" : "לילדים"}${i % 5 === 3 ? " עם אורות ומוזיקה בקופסה גדולה 1/12 בקרטון 288 יחידות" : ""}`, price: 100 + i / 2,
  category: i < 300 ? `קטגוריה מספר ${1 + (i % 20)}` : BIG, picture_link: i % 10 === 9 ? "" : `https://api.rivhit.co.il/online/FileService.svc/getItemPic/1/${SHAPES[i % 3]}`,
}));
const CATEGORIES = [...Array.from({ length: 20 }, (_, i) => ({ category: `קטגוריה מספר ${i + 1}`, n: 15 })), { category: BIG, n: 100 }];
const theShop = (more: Partial<Shop> = {}) => newShop({ products: LIST, categories: CATEGORIES, ...more });
const BOSS = theShop({ profile: { ...PROFILE, role: "manager" } });

/** A photo of the shape that its address asks for, as wide as the page wants it. */
const photo = (r: Route) => {
  const url = r.request().url(), w = Number(new URL(url).searchParams.get("w") ?? 480);
  const h = /wide/.test(url) ? w * 0.75 : /tall/.test(url) ? w / 0.75 : w;
  return r.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}'><rect width='100%' height='100%' fill='#cde'/></svg>` });
};
/** /collection/?k=…: the first 60 products, 10% cheaper. The third has a price of its own, the usual one. */
const collection = (r: Route) => {
  const { q, lim, off } = r.request().postDataJSON() as { q: string | null; lim: number; off: number };
  const head = { collection_name: "רשת הבדיקה", show_prices: true, discount_percent: 10 };
  const found = LIST.slice(0, 60).filter((p) => !q || p.name.includes(q));
  return r.fulfill({ json: found.length
    ? found.slice(off, off + lim).map((p, i) => ({ ...p, in_stock: true, list_price: p.price, price: off + i === 2 ? p.price : Math.round(p.price * 90) / 100, total: found.length, ...head }))
    : [{ id: null, name: "", category: null, picture_link: "", total: 0, ...head }] });
};

type Visit = { context: BrowserContext; page: Page; done: () => Promise<void> };
async function visit(browser: Browser, baseURL: string | undefined, device: object, { shop = theShop(), signedIn = false }: { shop?: Shop; signedIn?: boolean } = {}): Promise<Visit> {
  const context = await browser.newContext({ ...device, baseURL, locale: "he-IL", serviceWorkers: "block" });
  await mockSupabase(context, { rocket: true, shop });
  await context.route(/functions\/v1\/rivhit-img/, photo);
  await context.route(/\/rpc\/catalog_collection$/, collection);
  if (signedIn) await seedSession(context, {});
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !IGNORED.test(m.text())) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`)); // also a page that corrects its HTML
  return { context, page, done: async () => { expect(errors, errors.join("\n")).toEqual([]); await context.close(); } };
}

const cards = (page: Page) => page.locator(".kt-card");
/** The products of the server are here. A build may have others in its HTML, and a card of those is replaced under his finger. */
const listed = (page: Page) => expect(cards(page).first()).toContainText("צעצוע");
const search = (page: Page) => page.getByRole("searchbox");
const chip = (page: Page, name: string) => page.getByRole("group", { name: "סינון לפי קטגוריה" }).getByRole("button", { name, exact: false }).first();
const y = (page: Page) => page.evaluate(() => Math.round(scrollY));
/** Down like a finger does it: the next products come on the way. */
async function goDown(page: Page, to: number) {
  for (let at = 0; at < to; at += 700) { await page.evaluate((n) => scrollTo(0, n), Math.min(at + 700, to)); await page.waitForTimeout(40); }
  await expect.poll(() => y(page)).toBe(to);
  await page.waitForTimeout(300); // the cards that came into sight have their real heights now
}
/** The first card under the bars: which one, and where. */
const place = (page: Page) => page.evaluate(() => {
  const c = [...document.querySelectorAll<HTMLElement>(".kt-card")].find((e) => e.getBoundingClientRect().top > 260)!;
  return { name: c.querySelector("h3")!.textContent!, top: c.getBoundingClientRect().top };
});
/** How far this card is from where it was. */
const moved = (page: Page, was: { name: string; top: number }) => page.evaluate((w) => {
  const c = [...document.querySelectorAll<HTMLElement>(".kt-card")].find((e) => e.querySelector("h3")!.textContent === w.name);
  return c ? Math.abs(c.getBoundingClientRect().top - w.top) : Infinity;
}, was);
/** Pressed where it stands. Playwright's own click() moves the page a little first. */
async function press(page: Page, l: Locator) { const b = (await l.boundingBox())!; await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); }
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

// ------------------------------------------------------------------------------------------------- the way back --

for (const [name, device] of DEVICES) for (const path of ["prices/", "view/"]) {
  test(`${name}, /${path}: back from another page he stands where he was, with his category and his search`, async ({ browser, baseURL }) => {
    test.slow();
    const x = await visit(browser, baseURL, device), { page } = x;
    const signUp = page.locator("header").getByRole("link", { name: "פתיחת חשבון" });
    // Scrolled there; then the scrollbar pulled down to the last product that is there, so that what lies between was
    // never drawn; and inside a big category, which only the address remembers.
    for (const [question, jump] of [["", false], ["", true], [`?cat=${encodeURIComponent(BIG)}`, false]] as const) {
      await page.goto(path + question);
      await listed(page);
      await goDown(page, question ? 3600 : 5000);
      if (jump) await page.evaluate(() => scrollBy(0, [...document.querySelectorAll(".kt-card")].at(-1)!.getBoundingClientRect().top - innerHeight + 100));
      await page.waitForTimeout(500);
      const was = await place(page), drawn = await cards(page).count();
      await press(page, signUp);
      await expect(page).toHaveURL(/register/);
      await page.goBack();
      await expect.poll(() => moved(page, was)).toBeLessThan(3);
      await page.waitForTimeout(1500); // the list ran away by itself: all products within two seconds, and he looked at the footer
      expect(await moved(page, was)).toBeLessThan(3);
      expect(await cards(page).count()).toBeLessThanOrEqual(drawn + 48);
    }

    // With a question of his own.
    await page.goto(path);
    await chip(page, "קטגוריה מספר 18").click();
    await search(page).fill("לילדים");
    await expect(cards(page)).toHaveCount(14); // 137 is the fifteenth
    await signUp.click();
    await expect(page).toHaveURL(/register/);
    await page.goBack();
    await expect(cards(page)).toHaveCount(14);
    await expect(search(page)).toHaveValue("לילדים");
    await expect(chip(page, "קטגוריה מספר 18")).toHaveAttribute("aria-pressed", "true");
    // By a link he comes to the beginning, whatever he looked at before.
    await page.locator("header").getByRole("link", { name: "כרם טויס" }).click();
    await expect(page.getByRole("heading", { name: "איך מזמינים?" })).toBeVisible();
    await page.locator("footer").getByRole("link", { name: "הקטלוג", exact: true }).click();
    await expect(page).toHaveURL(/\/view\/$/);
    await expect(search(page)).toHaveValue("");
    await expect(chip(page, "הכל")).toHaveAttribute("aria-pressed", "true");
    expect(await y(page)).toBe(0);
    await x.done();
  });
}

// ----------------------------------------------------------------------------------------------- one product --

for (const path of ["prices/", "view/", "collection/?k=chain"]) {
  test(`/${path}: the phone's back button closes the product, and the list stays`, async ({ browser, baseURL }) => {
    const x = await visit(browser, baseURL, PHONE), { page } = x;
    const dialog = page.getByRole("dialog");
    await page.goto("accessibility/"); // he comes from somewhere
    await page.goto(path);
    await listed(page);
    await goDown(page, 3000);
    // A card that is cut by the edge of the screen: the focus goes back to it, and nothing moves.
    const cut = await page.evaluate(() => {
      const all = [...document.querySelectorAll(".kt-card")], n = all.findIndex((e) => e.getBoundingClientRect().top > innerHeight / 2);
      scrollBy(0, all[n].getBoundingClientRect().top - innerHeight + 100);
      return { n, x: all[n].getBoundingClientRect().left + 60 };
    });
    await page.waitForTimeout(300);
    const was = await place(page), url = page.url();
    const open = async () => { await page.touchscreen.tap(cut.x, PHONE.viewport.height - 40); await expect(dialog).toBeVisible(); };
    await open();
    await page.goBack();
    await expect(dialog).toHaveCount(0);
    expect(page.url()).toBe(url);
    await expect(cards(page).nth(cut.n)).toBeFocused();
    expect(await moved(page, was)).toBeLessThan(3);
    await page.goForward();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await moved(page, was)).toBeLessThan(3);
    // Closed by the X, there is no dead step in the way: the next "back" leaves the page.
    await open();
    await dialog.getByRole("button", { name: "סגירת התצוגה המקדימה" }).tap();
    await expect(dialog).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/accessibility/);
    // Loaded again while a product is open: the list, and again no dead step.
    await page.goto(path);
    await listed(page);
    await cards(page).first().tap();
    await expect(dialog).toBeVisible();
    await page.reload();
    await listed(page);
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => !!(history.state as { ktPreview?: unknown } | null)?.ktPreview)).toBe(false);
    await page.goBack();
    await expect(page).toHaveURL(/accessibility/);
    await x.done();
  });
}

/** The photo in the window: how big it is painted, and whether all of it is there and in its own shape. */
const seen = (page: Page) => page.getByRole("dialog").locator("img").evaluate(async (el) => {
  await Promise.all(el.closest("[role=dialog]")!.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined))); // the window grows as it opens
  const img = el as HTMLImageElement, box = img.getBoundingClientRect(), shape = img.naturalWidth / img.naturalHeight;
  const width = getComputedStyle(img).objectFit === "contain" ? Math.min(box.width, box.height * shape) : box.width, height = width === box.width && getComputedStyle(img).objectFit !== "contain" ? box.height : width / shape;
  const r = { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, right: box.right - (box.width - width) / 2, bottom: box.bottom - (box.height - height) / 2 };
  let whole = img.complete && Math.abs(width / height - shape) < 0.02 && r.top >= 0 && r.bottom <= innerHeight;
  for (let e = img.parentElement; e && e !== document.body; e = e.parentElement) {
    const b = e.getBoundingClientRect();
    if (getComputedStyle(e).overflowY !== "visible" && (r.top < b.top - 1 || r.bottom > b.bottom + 1 || r.left < b.left - 1 || r.right > b.right + 1)) whole = false;
  }
  return { whole, width, height };
});
for (const [name, device, times] of [["phone", PHONE, 1.9], ["small phone", SMALL, 1.9], ["computer", COMPUTER, 1.4]] as const) for (const path of ["view/", "collection/?k=chain"]) {
  test(`${name}, /${path}: the whole toy is in the window, and a press makes it bigger`, async ({ browser, baseURL }) => {
    const x = await visit(browser, baseURL, device), { page } = x;
    const dialog = page.getByRole("dialog");
    await page.goto(path);
    await listed(page);
    for (const [i, shape] of SHAPES.entries()) {
      await cards(page).nth(i).click();
      await expect.poll(async () => (await seen(page)).whole, shape).toBe(true);
      const before = await seen(page);
      expect(Math.max(before.width, before.height), shape).toBeGreaterThan(220);
      await page.waitForTimeout(450); // so soon after opening it is the second of two taps on the card
      await dialog.getByRole("button", { name: "הגדלת התמונה" }).click();
      await expect.poll(async () => (await seen(page)).width / before.width, shape).toBeGreaterThan(times);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      await dialog.getByRole("button", { name: "הקטנת התמונה" }).click();
      await expect.poll(async () => (await seen(page)).width, shape).toBeCloseTo(before.width, 0);
      await page.keyboard.press("Escape");
    }
    // Nothing to enlarge, and nobody is invited to try.
    await cards(page).nth(9).click();
    await expect(dialog.getByRole("img", { name: "תמונת המוצר אינה זמינה" })).toBeVisible();
    await expect(dialog.getByRole("button")).toHaveCount(1);
    await expect(dialog.getByText("להגדלה")).toHaveCount(0);
    await x.done();
  });
}

// ------------------------------------------------------------------------------------- search and categories --

for (const [name, device] of DEVICES) test(`${name}: a search from deep inside the list shows its answer, also a very short one`, async ({ browser, baseURL }) => {
  const x = await visit(browser, baseURL, device), { page } = x;
  for (const path of ["prices/", "collection/?k=chain"]) {
    await page.goto(path);
    await listed(page);
    await goDown(page, 2500);
    const word = path === "prices/" ? "סביבון" : "037";
    await search(page).fill(word);
    await expect(cards(page)).toHaveCount(1);
    const at = async () => { const [f, c] = [await search(page).boundingBox(), await cards(page).first().boundingBox()]; return f!.y > 0 && c!.y > f!.y + f!.height && c!.y < device.viewport.height - 100; };
    await expect.poll(at, "the field and the product are on the screen").toBe(true);
    await search(page).fill("אין דבר כזה בכלל");
    await expect(page.getByText(/לא נמצאו מוצרים עבור ״אין דבר כזה בכלל״/)).toBeInViewport();
    // The results follow every letter; the search key of the keyboard only closes it.
    await search(page).press("Enter");
    await expect(search(page)).not.toBeFocused();
  }
  await x.done();
});

test("a category far along the row: it is lit and in sight, it has a name, and the search says where it looks", async ({ browser, baseURL }) => {
  const x = await visit(browser, baseURL, PHONE), { page } = x;
  const inSight = (c: Locator) => expect.poll(() => c.evaluate((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })).toBe(true);
  await page.goto(`view/?cat=${encodeURIComponent("קטגוריה מספר 17")}`);
  await expect(cards(page)).toHaveCount(15);
  await expect(chip(page, "קטגוריה מספר 17")).toHaveAttribute("aria-pressed", "true");
  await inSight(chip(page, "קטגוריה מספר 17"));
  await expect(page.getByText("15 מוצרים בקטגוריה ״קטגוריה מספר 17״ · לצפייה בלבד")).toBeVisible();
  expect(await y(page), "only the row moves").toBe(0);
  // The word is there, but in another category.
  await search(page).fill("סביבון");
  const all = page.getByRole("button", { name: "חיפוש בכל הקטלוג" });
  await expect(page.getByText("לא נמצאו מוצרים בקטגוריה ״קטגוריה מספר 17״ · לצפייה בלבד")).toBeVisible(); // not "0 מוצרים": there are 15
  await expect(page.getByText(/לא נמצאו מוצרים עבור ״סביבון״ בקטגוריה ״קטגוריה מספר 17״/)).toBeVisible();
  await all.tap();
  await expect(cards(page)).toHaveCount(1);
  await expect(page.getByText("נמצא מוצר אחד · לצפייה בלבד")).toBeVisible();
  await expect(all).toHaveCount(0);
  await expect(chip(page, "הכל")).toHaveAttribute("aria-pressed", "true");
  await inSight(chip(page, "הכל"));
  // The address says what he sees: for a reload, and for whoever gets the link.
  expect(new URL(page.url()).search).toBe("");
  await search(page).fill("");
  await chip(page, "קטגוריה מספר 5").tap();
  expect(new URL(page.url()).searchParams.get("cat")).toBe("קטגוריה מספר 5");
  await page.reload();
  await expect(chip(page, "קטגוריה מספר 5")).toHaveAttribute("aria-pressed", "true");
  await expect(cards(page)).toHaveCount(15);
  await x.done();
});

for (const [name, device] of DEVICES) test(`${name}: "קטלוג" in the menu and at the foot, pressed inside a category: all products again, from the top`, async ({ browser, baseURL }) => {
  const x = await visit(browser, baseURL, device), { page } = x;
  const whole = async () => {
    await expect(chip(page, "הכל")).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => cards(page).count()).toBeGreaterThan(40);
    await expect(search(page)).toHaveValue("");
    expect(new URL(page.url()).search).toBe("");
    await expect.poll(() => y(page)).toBe(0);
  };
  await page.goto("");
  await page.locator("main").getByRole("link", { name: /^קטגוריה מספר 7\D/ }).click();
  await expect(cards(page)).toHaveCount(15);
  await goDown(page, 500);
  if (name === "phone") await press(page, page.getByRole("button", { name: "תפריט" }));
  await press(page, page.locator("header").getByRole("link", { name: "קטלוג", exact: true }));
  await whole();
  // At the foot, with a search in another category.
  await chip(page, "קטגוריה מספר 5").click();
  await search(page).fill("לילדים");
  await expect(cards(page)).toHaveCount(15);
  await page.locator("footer").getByRole("link", { name: "הקטלוג", exact: true }).click();
  await whole();
  // It is the same page, so it is no step of its own on the way back.
  await page.goBack();
  await expect(page.getByRole("heading", { name: "איך מזמינים?" })).toBeVisible();
  await x.done();
});

// ------------------------------------------------------------------------------------------------- the prices --

test("first visit, and the prices do not come: the page says so, and a press brings them", async ({ browser, baseURL }) => {
  const x = await visit(browser, baseURL, PHONE), { page } = x;
  let broken = true;
  await x.context.route(/\/public-catalog\.json/, (r) => r.fulfill({ json: { version: "v0", builtAt: Date.now() - 3_600_000, settings: {}, categories: CATEGORIES, rows: LIST.map(({ id, name, category, picture_link, rotation_override }) => ({ id, name, category, picture_link, rotation_override })) } }));
  await x.context.route(/\/rpc\/catalog_public/, (r) => (broken ? r.fulfill({ status: 500, json: { message: "down" } }) : r.fallback()));
  await page.goto("prices/");
  const word = page.getByText("המחירים לא הגיעו. בדקו את החיבור ונסו שוב.");
  await expect(word).toBeVisible({ timeout: 15_000 });
  await listed(page);
  await expect(cards(page).filter({ hasText: "₪" })).toHaveCount(0);
  await expect(page.getByText("מהביקור האחרון")).toHaveCount(0); // there was none
  broken = false;
  await page.getByRole("button", { name: "נסו שוב" }).tap();
  await expect(cards(page).first()).toContainText("₪100.00");
  await expect(word).toHaveCount(0);
  await x.done();
});

test("the price: heard with the name, and never broken in the middle, three in a row", async ({ browser, baseURL }) => {
  const x = await visit(browser, baseURL, SMALL), { page } = x;
  await page.goto("prices/");
  await expect(page.getByRole("button", { name: `תצוגה מקדימה: ${LIST[7].name}, ₪103.50`, exact: true })).toBeVisible();
  for (const width of [320, 345, 390]) {
    await page.setViewportSize({ width, height: 700 });
    for (const n of ["3", "2"]) {
      await page.getByRole("group", { name: "כמה מוצרים בשורה" }).getByRole("button", { name: n, exact: true }).tap();
      const lines = await page.evaluate(() => [...document.querySelectorAll(".kt-card")].slice(0, 12).map((c) => {
        const t = [...c.querySelectorAll("div")].find((d) => /^₪/.test(d.textContent ?? "") && !d.children.length)!, r = document.createRange();
        r.selectNodeContents(t);
        return new Set([...r.getClientRects()].map((b) => Math.round(b.top))).size + (r.getBoundingClientRect().width > c.clientWidth ? 100 : 0);
      }));
      expect(new Set(lines), `${width}px, ${n} in a row`).toEqual(new Set([1]));
    }
  }
  await x.done();
});

// ------------------------------------------------------------------------------- the list made for one customer --

test("a customer's own list: its name and its size, no number before it is known, and an honest word about the discount", async ({ browser, baseURL }) => {
  const x = await visit(browser, baseURL, PHONE), { page } = x;
  let answer = () => {};
  const wait = new Promise<void>((ok) => { answer = ok; });
  await x.context.route(/\/rpc\/catalog_collection$/, async (r) => { await wait; await r.fallback(); });
  await page.goto("collection/?k=chain");
  await expect(page.getByText("טוען מוצרים…")).toBeVisible();
  await expect(page.getByText(/\d+ מוצרים/)).toHaveCount(0);
  answer();
  const meta = page.getByText("קטלוג מותאם אישית · 60 מוצרים · לצפייה בלבד");
  await expect(meta).toBeVisible();
  await expect(page).toHaveTitle("קטלוג אישי — כרם טויס"); // he may keep the link
  await expect(page.getByText("🎁 הנחה של 10% — כבר מחושבת במחירים")).toBeVisible();
  // The third one costs what it always did.
  await expect(cards(page).nth(2)).toContainText("₪101.00");
  await expect(cards(page).nth(2).locator("s")).toHaveCount(0);
  await search(page).fill("037");
  await expect(cards(page)).toHaveCount(1);
  await expect(meta, "the size of the list, whatever he looks for").toBeVisible();
  // The line goes through the old price, and does not touch the new one.
  await cards(page).first().tap();
  await expect(page.getByRole("dialog").locator("s")).toHaveText(/^₪118\.50$/);
  await expect(page.getByRole("dialog")).toContainText("₪106.65");
  await x.done();
});

// ------------------------------------------------------------------------------------------ around every page --

const ADMIN = ["admin/", "admin/inventory/", "admin/prices/", "admin/hidden/", "admin/finished/", "admin/collections/", "admin/fix-images/", "admin/images-review/", "admin/customers/", "admin/agents/", "admin/team/", "admin/collect/", "admin/customer/", "admin/reports/"];
for (const [name, device] of [...DEVICES, ["small phone", SMALL]] as const) test(`${name}: the staff's update button is at the top of every admin page and lies on nothing`, async ({ browser, baseURL }) => {
  test.slow();
  const x = await visit(browser, baseURL, device, { shop: BOSS, signedIn: true }), { page } = x;
  const button = page.getByRole("button", { name: "עדכון תוכנה" });
  /** Its face is on the screen, a finger hits it, and nothing else that can be pressed is under it. */
  const clear = () => button.evaluate((b) => {
    const area = b.getBoundingClientRect(), r = b.firstElementChild!.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const on = [...document.querySelectorAll("a, button, input, select, textarea")].filter((e) => {
      const o = e.getBoundingClientRect();
      return e !== b && o.width > 0 && getComputedStyle(e).visibility === "visible" && Math.min(o.right, area.right) - Math.max(o.left, area.left) > 1 && Math.min(o.bottom, area.bottom) - Math.max(o.top, area.top) > 1;
    });
    return { seen: !!top && b.contains(top) && r.left >= 0 && r.right <= innerWidth && r.top >= 0, inHeader: !!b.closest("header"), position: getComputedStyle(b).position, on: on.filter((e) => e.closest("header")).map((e) => e.textContent) };
  });
  for (const path of ADMIN) {
    await page.goto(path);
    await expect(page.locator("main")).toBeVisible();
    await expect.poll(clear, { message: path, timeout: 15_000 }).toEqual({ seen: true, inHeader: true, position: "static", on: [] });
    expect(await sideways(page), path).toBeLessThanOrEqual(0);
  }
  await page.evaluate(() => scrollTo(0, 9999));
  await expect.poll(async () => (await clear()).seen, "also from the end of a long page").toBe(true);
  await button.click();
  await expect(page).toHaveURL(/_v=\d+/);
  await expect(button).toBeEnabled();
  // The customers' pages do not have it: there it would be in the way of the cart.
  for (const path of ["catalog/", "account/", "prices/", ""]) { await page.goto(path); await expect(page.locator("header").first()).toBeVisible(); await expect(button, path || "/").toHaveCount(0); }
  await x.done();
});

test("an admin page that broke: the header is gone, and its card has the update button", async ({ browser, baseURL }) => {
  for (const [link, title] of [["ניהול", "admin"], ["קטלוג", "catalog"]] as const) {
    const { context, page } = await visit(browser, baseURL, COMPUTER, { shop: BOSS, signedIn: true });
    const way = page.locator("header").getByRole("link", { name: link, exact: true });
    await page.goto("accessibility/");
    await expect(way).toBeVisible();
    // No page with a header can be drawn from now on, until it is loaded again.
    await page.evaluate(() => {
      const real = document.createElement.bind(document);
      document.createElement = ((name: string, more?: ElementCreationOptions) => { if (name === "header") throw new Error("broken on purpose"); return real(name, more); }) as typeof document.createElement;
    });
    await way.click();
    await expect(page).toHaveURL(new RegExp(title));
    await expect(page.getByRole("heading", { name: "משהו השתבש" })).toBeVisible();
    const button = page.getByRole("button", { name: "עדכון תוכנה" });
    await expect(button).toHaveCount(title === "admin" ? 1 : 0); // a customer has no use for it
    if (title === "admin") {
      await button.click();
      await expect(page).toHaveURL(/_v=\d+/);
      await expect(page.getByRole("heading", { name: "ניהול", exact: true })).toBeVisible();
    }
    await context.close(); // not done(): the error is in the console, as it should be
  }
});

test("the links at the foot of the page and on the home page lead a guest and a customer to their own places", async ({ browser, baseURL }) => {
  const guest = await visit(browser, baseURL, PHONE), foot = (p: Page) => p.locator("footer");
  await guest.page.goto("");
  await expect(foot(guest.page).getByRole("link", { name: "הקטלוג", exact: true })).toHaveAttribute("href", /\/view\/?$/);
  await expect(foot(guest.page).getByRole("link", { name: "פתיחת חשבון" })).toBeVisible();
  await expect(guest.page.getByRole("link", { name: /בלי צורך בחשבון/ })).toBeVisible();
  await expect(guest.page.locator("main")).toContainText("₪3,500"); // like everywhere else, not "3,500 ₪"
  await expect(guest.page.locator("main")).not.toContainText("3,500 ₪");
  const whole = (p: Page) => p.locator("main").getByRole("link", { name: /^לקטלוג המלא/ });
  await guest.page.goto("p/");
  await expect(whole(guest.page)).toHaveAttribute("href", /\/view\/?$/);
  await guest.done();

  const customer = await visit(browser, baseURL, PHONE, { signedIn: true });
  await customer.page.goto("");
  await expect(foot(customer.page).getByRole("link", { name: "הקטלוג", exact: true })).toHaveAttribute("href", /\/catalog\/?$/);
  for (const name of ["פתיחת חשבון", "התחברות"]) await expect(foot(customer.page).getByRole("link", { name })).toHaveCount(0);
  await expect(customer.page.getByRole("link", { name: /בלי צורך בחשבון/ })).toHaveCount(0);
  // A product on the home page opens the product, where he sees his price.
  const product = customer.page.locator('main a[href*="/product/?id="]');
  if (await customer.page.locator("main a h3").count()) await expect(product.first()).toBeVisible();
  await customer.page.goto("p/"); // the page is open to everybody, and his catalogue is the one with his prices
  await expect(whole(customer.page)).toHaveAttribute("href", /\/catalog\/?$/);
  await customer.done();
});

test("on paper: nothing beside the page or over it, a name that can be read, and a word about what is not there", async ({ browser, baseURL }) => {
  const x = await visit(browser, baseURL, COMPUTER), { page } = x;
  for (const [path, all] of [["prices/", LIST.length], ["collection/?k=chain", 60]] as const) {
    await page.goto(path);
    await listed(page);
    await goDown(page, 1200);
    // What stood 9,999 px beside the page made the printer shrink everything to half its size.
    const beside = await page.evaluate(() => [...document.body.querySelectorAll("a")].filter((a) => { const r = a.getBoundingClientRect(); return r.right > innerWidth + 200 || r.left < -200; }).map((a) => a.textContent));
    expect(beside).toEqual([]);
    const note = page.getByText(/^מודפסים כאן/);
    await expect(note).toHaveCount(await cards(page).count() < all ? 1 : 0);
    await expect(note).toBeHidden();
    await page.emulateMedia({ media: "print" });
    const paper = await page.evaluate(() => {
      const [header, bar, name] = ["header", "main [class*=toolbar]", "header [class*=wordmark]:not([class*=Wrap])"].map((q) => document.querySelector(q)!);
      return { stuck: [header, bar].map((e) => getComputedStyle(e).position).filter((p) => p === "sticky" || p === "fixed"), ink: getComputedStyle(name).webkitTextFillColor };
    });
    expect(paper.stuck).toEqual([]);
    expect(paper.ink).not.toMatch(/, 0\)|transparent/);
    // Not all of it is drawn: the paper says how much. At the end of the list there is nothing to say.
    if (path === "prices/") await expect(note).toHaveText(`מודפסים כאן ${await cards(page).count()} מתוך ${all} מוצרים. כדי להדפיס את כולם, גללו קודם עד סוף הרשימה.`);
    await page.emulateMedia({ media: "screen" });
    await expect.poll(async () => { await page.evaluate(() => scrollTo(0, 1e6)); return cards(page).count(); }).toBe(all);
    await expect(note).toHaveCount(0);
  }
  await x.done();
});

test("a window over the page, on a computer with a real scrollbar: the page behind it does not move", async ({ baseURL }) => {
  const own = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium", ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--disable-component-update", "--disable-background-networking"] });
  try {
    const x = await visit(own, baseURL, COMPUTER), { page } = x;
    await page.goto("view/");
    await listed(page);
    const at = () => page.evaluate(() => ({ logo: document.querySelector("header a")!.getBoundingClientRect().right, card: document.querySelector(".kt-card")!.getBoundingClientRect().left, bar: innerWidth - document.documentElement.clientWidth }));
    const before = await at();
    expect(before.bar).toBeGreaterThan(5);
    await cards(page).first().click();
    const window_ = page.getByRole("dialog");
    await expect(window_).toBeVisible();
    expect(await at()).toEqual({ ...before, bar: 0 });
    // The dark layer covers the place of the scrollbar too.
    expect(await window_.evaluate((d) => { const r = d.parentElement!.getBoundingClientRect(); return [r.left, r.right === innerWidth]; })).toEqual([0, true]);
    await page.keyboard.press("Escape");
    await expect(window_).toHaveCount(0);
    expect(await at()).toEqual(before);
    await x.done();
  } finally { await own.close(); }
});

test("in a low window (a phone on its side, a laptop with big letters) the bars leave the screen to the products", async ({ browser, baseURL }) => {
  const free = (p: Page) => p.evaluate(() => { let n = 0; for (let at = 2; at < innerHeight; at += 4) if (document.elementFromPoint(innerWidth / 2, at)?.closest(".kt-card, [class*=grid]")) n += 4; return n / innerHeight; });
  const x = await visit(browser, baseURL, { ...PHONE, viewport: { width: 786, height: 330 } }), { page } = x;
  await page.goto("view/");
  await listed(page);
  await goDown(page, 1500);
  expect(await free(page)).toBeGreaterThan(0.9);
  await x.done();
  // Upright they stay: he searches from everywhere. Also when the keyboard takes half of the screen.
  const up = await visit(browser, baseURL, { ...PHONE, viewport: { width: 390, height: 420 } });
  await up.page.goto("view/");
  await listed(up.page);
  await goDown(up.page, 1500);
  await expect(search(up.page)).toBeInViewport();
  await up.done();
});

test("a phone with big letters: nothing is wider than the screen, and a finger hits what is there", async ({ browser, baseURL }) => {
  const x = await visit(browser, baseURL, PHONE), { page } = x;
  for (const path of ["", "view/", "collection/?k=chain"]) {
    await page.goto(path);
    if (path) await listed(page);
    for (const letters of ["100%", "130%", "160%"]) for (const width of [320, 345, 360, 393]) {
      await page.setViewportSize({ width, height: 760 });
      expect(await page.evaluate((f) => { document.documentElement.style.fontSize = f; return document.documentElement.scrollWidth - document.documentElement.clientWidth; }, letters), `/${path} at ${width}px, letters ${letters}`).toBeLessThanOrEqual(0);
    }
  }
  await page.setViewportSize({ width: 390, height: 760 });
  /** How high the place is in which a finger hits this. */
  const reach = (l: Locator) => l.evaluate((e) => {
    e.scrollIntoView({ block: "center" });
    const r = e.getBoundingClientRect(), x = r.left + r.width / 2;
    let n = 0;
    for (let at = r.top - 30; at < r.bottom + 30; at++) { const t = document.elementFromPoint(x, at); if (t && (t === e || e.contains(t))) n++; }
    return n;
  });
  await page.goto("");
  // Above the number is the edge of the screen, and below it the buttons of the bar.
  expect(await reach(page.locator('header a[href^="tel:"]')), "the phone number at the top").toBeGreaterThanOrEqual(39);
  for (const l of [...await page.locator("footer a").all(), page.getByRole("link", { name: /כבר קונים אצלנו/ }), page.getByRole("link", { name: /בלי צורך בחשבון/ })])
    expect(await reach(l), await l.innerText()).toBeGreaterThanOrEqual(43);
  await page.goto("view/");
  expect(await reach(chip(page, "קטגוריה מספר 2"))).toBeGreaterThanOrEqual(43);
  await x.done();
});

test("a short page fills the window: the footer ends where the window ends", async ({ browser, baseURL }) => {
  const x = await visit(browser, baseURL, { viewport: { width: 1920, height: 1080 } }), { page } = x;
  await x.context.route(/\/rpc\/catalog_collection$/, (r) => r.fulfill({ json: [] }));
  for (const path of ["collection/?k=nothing", "no-such-page/"]) {
    await page.goto(path);
    await expect(page.locator("footer")).toBeVisible();
    await expect.poll(() => page.locator("footer").evaluate((e) => Math.round(innerHeight - e.getBoundingClientRect().bottom)), path).toBeLessThanOrEqual(2);
  }
  await x.done();
});

// --------------------------------------------------------------------------------------- the pages of the build --

const out = join(__dirname, "..", "out");

test("a product of the home page and its public page: a guest learns how to get an account, a customer goes on to his price", async ({ browser, baseURL }) => {
  const file = join(out, "public-catalog.json");
  const built = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { rows: Product[] }).rows : [];
  test.skip(!built.length, "this build has no products (see the top of shopFast.offline.spec.ts)");
  const shop = theShop({ products: built.map((p, i) => ({ ...LIST[0], ...p, price: 10 + (i % 50) })) });
  for (const signedIn of [false, true]) {
    const x = await visit(browser, baseURL, PHONE, { shop, signedIn }), { page } = x;
    await page.goto("");
    const card = page.locator(signedIn ? 'main a[href*="/product/?id="]' : 'main a[href*="/p/"]').first();
    await expect(card).toBeVisible();
    const id = /([^/=]+)\/?$/.exec((await card.getAttribute("href"))!)![1], name = built.find((p) => p.id === id)!.name;
    await card.tap();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await page.goto(`p/${id}/`);
    const box = page.getByRole("region", { name: "מחירים והזמנה" }).getByRole("link");
    await expect(box).toHaveText(signedIn ? ["למחיר ולהזמנה"] : ["פתיחת חשבון", "התחברות"]);
    if (signedIn) await expect(box).toHaveAttribute("href", `/kerem-orders/product/?id=${id}`);
    await expect(page.getByRole("link", { name: /^לקטלוג המלא/ })).toHaveAttribute("href", signedIn ? /\/catalog\/?$/ : /\/view\/?$/);
    await x.done();
  }
});

test("a link in WhatsApp says what it is, and every page has a name of its own", () => {
  test.skip(!existsSync(join(out, "index.html")), "no build here");
  const page = (p: string) => readFileSync(join(out, p), "utf8");
  const of = (html: string, what: RegExp) => what.exec(html)?.[1] ?? "";
  const card = (p: string) => { const h = page(p); return { title: of(h, /<title>([^<]*)/), og: of(h, /property="og:title" content="([^"]*)/), about: of(h, /property="og:description" content="([^"]*)/) }; };
  const [home, view, prices, collection] = ["index.html", "view/index.html", "prices/index.html", "collection/index.html"].map(card);
  expect(new Set([home, view, prices, collection].map((c) => c.og)).size).toBe(4);
  expect(new Set([home, view, prices, collection].map((c) => c.about)).size).toBe(4);
  expect(prices.og).toContain("מחירון");
  expect(view.og).not.toContain("מחיר");
  for (const c of [home, view, prices, collection]) { expect(c.title).toContain("כרם טויס"); expect(c.about).not.toBe(""); }
  expect(of(page("404.html"), /<title>([^<]*)/)).toContain("העמוד לא נמצא");
  // 20 addresses of the home page (/view/?cat=…) are one page for Google.
  expect(of(page("view/index.html"), /rel="canonical" href="([^"]*)/)).toMatch(/\/view\/$/);
  expect(of(page("index.html"), /rel="canonical" href="([^"]*)/)).toMatch(/\/kerem-orders\/$/);
});
