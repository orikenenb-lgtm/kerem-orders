// Temporary, never merged. Two test people, made for this hour and deleted afterwards, use the live site signed in: a
// customer and a worker who may only look. Their password is made on this machine and never leaves it. Only numbers,
// times and yes/no are written down, no names and no pictures. Nothing is sent, saved or ordered.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
const { chromium } = createRequire(new URL("../landing/package.json", import.meta.url))("@playwright/test");
const kit = process.env.LAB ? await import(process.env.LAB) : null; // a trial on my own machine, against the stand-in database
const lab = kit && await kit.open({ as: "guest", device: "phone" });
const SITE = lab?.base ?? "https://orikenenb-lgtm.github.io/kerem-orders/";
const PASS = kit ? "" : readFileSync(`${process.env.RUNNER_TEMP}/pass`, "utf8").trim();
const CUSTOMER = kit ? ["person3@lab.invalid", "pass-3-word"] : ["live-check-customer@example.invalid", PASS], WORKER = kit ? ["person6@lab.invalid", "pass-6-word"] : ["live-check-worker@example.invalid", PASS];
const out = new URL("./out/", import.meta.url).pathname; mkdirSync(out, { recursive: true });
const { id: build, db } = await (await fetch(`${SITE}build-id.json?t=${Date.now()}`)).json();
const TRIES = kit ? 1 : 90;
const report = { at: new Date().toISOString(), build, db, checks: [], times: {}, bad: [], errors: [] };
const say = (what, ok, more = "") => { report.checks.push({ what, ok: !!ok, more }); console.log(ok ? "ok  " : "BAD ", what, more); };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const browser = kit ? null : await chromium.launch({ executablePath: "/usr/bin/google-chrome" });
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: "he-IL", timezoneId: "Asia/Jerusalem", userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36" };
async function open(options) {
  const { context, page } = kit ? await kit.open({ as: "guest", device: options.isMobile ? "phone" : "computer" }) : await (async () => { const context = await browser.newContext(options); return { context, page: await context.newPage() }; })();
  page.setDefaultTimeout(kit ? 9_000 : 25_000);
  page.on("pageerror", (e) => report.errors.push(String(e).slice(0, 200)));
  page.on("response", (r) => { const u = new URL(r.url()); if (r.status() >= 400 && /supabase\.co|github\.io/.test(u.host)) report.bad.push(`${r.status()} ${u.pathname.slice(0, 80)}`); });
  return { context, page };
}
/** Until the test people exist (they are put into the database from outside). */
async function signIn(page, [email, pass]) {
  for (let i = 0; i < TRIES; i++) {
    await page.goto(`${SITE}login/`);
    await page.locator('input[autocomplete="username"], input[autocomplete="email"]').first().fill(email);
    await page.locator("#login-password").fill(pass);
    const t = Date.now();
    await page.locator('button[type="submit"]').first().click();
    const ok = await page.waitForURL(/\/(catalog|admin)/, { timeout: 12_000 }).then(() => true, () => false);
    if (ok) return t;
    await sleep(8_000);
  }
  throw new Error("nobody could sign in");
}
const price = (s) => Number((s ?? "").replace(/[^\d.]/g, ""));

try {
  // ---------------------------------------------------------------- the customer
  const { context, page } = await open(PHONE);
  const t0 = await signIn(page, CUSTOMER);
  const cards = page.locator("[data-pid]");
  await cards.first().waitFor();
  report.times["sign in, until the products stand there"] = Date.now() - t0;
  say("signed in as a customer, the products are there", await cards.count() > 5, `${await cards.count()} cards`);
  const text = async () => (await page.locator("#main-content").innerText()).replace(/\s+/g, " ");
  say("all products are counted", /683 מוצרים/.test(await text()));
  say("cards have prices", /₪\s?\d|\d\s?₪/.test(await cards.first().innerText()));
  const bigEnough = await page.waitForFunction(() => [...document.querySelectorAll("[data-pid] img")].slice(0, 4).every((i) => i.complete && i.naturalWidth > 50), null, { timeout: 15_000 }).then(() => true, () => false);
  say("the first photos are there", bigEnough);

  let t = Date.now();
  await page.locator("#kt-catalog-search").fill("פוקימון");
  await page.waitForFunction(() => { const c = [...document.querySelectorAll("[data-pid]")]; return c.length > 0 && c.slice(0, 4).every((x) => /פוקימון/.test(x.textContent)); });
  report.times["search"] = Date.now() - t;
  say("the search finds", true, `${await cards.count()} cards`);
  await page.locator("#kt-catalog-search").fill("");
  await page.waitForFunction(() => /683 מוצרים/.test(document.querySelector("#main-content")?.innerText.replace(/\s+/g, " ") ?? ""));

  const chip = page.locator('[aria-label="סינון לפי קטגוריה"] button').nth(2), label = await chip.innerText(), n = Number(label.match(/\((\d+)\)/)?.[1]);
  t = Date.now(); await chip.tap();
  await page.waitForFunction((x) => new RegExp(`(^|\\D)${x} מוצרים`).test(document.querySelector("#main-content")?.innerText.replace(/\s+/g, " ") ?? ""), n);
  report.times["category"] = Date.now() - t; say("a category shows its products", true, String(n));

  const card = cards.nth(1), shown = price((await card.innerText()).match(/₪[\d,]+\.\d\d|[\d,]+\.\d\d\s?₪/)?.[0]);
  t = Date.now(); await card.locator("a").first().tap();
  await page.waitForURL(/\/product\//); await page.locator("main:visible h1").first().waitFor();
  report.times["product"] = Date.now() - t;
  const product = (await page.locator("#main-content").innerText()).replace(/\s+/g, " ");
  say("the product opens with the same price as on its card", product.includes(shown.toFixed(2)), "");
  t = Date.now();
  const sharp = await page.waitForFunction(() => [...document.querySelectorAll("#main-content img")].some((i) => i.complete && i.naturalWidth >= 700 && i.getBoundingClientRect().height > 100), null, { timeout: 20_000 }).then(() => true, () => false);
  report.times["big photo"] = Date.now() - t; say("the big photo is there", sharp);
  await page.getByRole("button", { name: /הוספה לעגלה|הוסיפו לעגלה|הוספה/ }).first().tap();
  await page.waitForFunction(() => Object.keys(JSON.parse(localStorage.getItem("kt_cart_v2") ?? "{}")).length === 1);
  say("a product goes into the cart", true);
  await page.goBack(); await cards.first().waitFor();
  await page.locator('button[aria-haspopup="dialog"]').filter({ hasText: "העגלה" }).first().tap();
  const drawer = page.locator('[role="dialog"][aria-label="עגלת הקניות"]'); await drawer.waitFor();
  const qty = await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem("kt_cart_v2")))[0].qty);
  await page.waitForTimeout(1500);
  say("the cart adds up", (await drawer.innerText()).replace(/,/g, "").includes((Math.round(shown * qty * 100) / 100).toFixed(2)), `quantity ${qty}`);
  await page.evaluate(() => localStorage.removeItem("kt_cart_v2"));

  await page.goto(`${SITE}account/`);
  await page.locator("#main-content").getByText(/עוד לא ביצעתם/).first().waitFor();
  say("my orders: none yet", true);
  t = Date.now(); await page.goto(`${SITE}catalog/`); await cards.first().waitFor();
  report.times["catalogue, second visit"] = Date.now() - t; say("the second visit, still signed in", true);
  await page.goto(`${SITE}admin/quotes/`); await page.waitForTimeout(4000);
  say("a customer does not see the quotes", await page.locator('[data-testid="q-list"] a').count() === 0);
  await context.close();

  // ------------------------------------------------- a worker who may only look
  const w = await open({ viewport: { width: 1280, height: 900 }, locale: "he-IL", timezoneId: "Asia/Jerusalem" });
  await signIn(w.page, WORKER);
  t = Date.now(); await w.page.goto(`${SITE}admin/quotes/`);
  const quotes = w.page.locator('[data-testid^="q-card-"][href]'); await quotes.first().waitFor();
  report.times["quotes list"] = Date.now() - t; say("the list of quotes", await quotes.count() > 0, `${await quotes.count()} quotes`);
  t = Date.now(); await quotes.first().click();
  await w.page.locator('[data-testid^="q-line-"]').first().waitFor();
  report.times["one quote with its lines"] = Date.now() - t; say("a quote opens with its lines", true, `${await w.page.locator('li[data-testid^="q-line-"]').count()} lines`);
  await w.page.waitForTimeout(4000); // the live answer of Rivhit
  // Next.js has an invisible announcer of its own with the same role: only what stands inside the page counts. Numbers are masked.
  const alerts = async () => (await w.page.locator('#main-content [role="alert"]:visible').allInnerTexts()).map((x) => x.replace(/\d/g, "#").replace(/\s+/g, " ").slice(0, 120));
  let a = await alerts(); say("no error on the quote", a.length === 0, a.join(" | "));
  t = Date.now(); await w.page.goto(`${SITE}admin/quotes/`); await quotes.first().waitFor(); report.times["quotes list, second visit"] = Date.now() - t;
  t = Date.now(); await w.page.goto(`${SITE}admin/inventory/`);
  await w.page.locator("#main-content").getByText(/ספיר/).first().waitFor(); await w.page.waitForTimeout(3000);
  report.times["stock count"] = Date.now() - t - 3000;
  a = await alerts(); say("the stock count screen opens without an error", a.length === 0, a.join(" | "));
  const said = (await w.page.locator("#main-content").innerText()).replace(/\s+/g, " ").replace(/\d/g, "#");
  say("the stock count is not empty", said.length > 60, `${said.length} letters`);
  for (const path of ["prices/", "p/", "accessibility/"]) { await w.page.goto(`${SITE}${path}`); await w.page.waitForTimeout(800); say(`the page ${path}`, (await w.page.locator("#main-content").innerText()).length > 200); }
  await w.context.close();
} catch (e) { say("the walk came to its end", false, String(e).slice(0, 300)); }
await browser?.close(); await kit?.done();
report.badCount = report.bad.length; report.bad = [...new Set(report.bad)].slice(0, 30);
writeFileSync(`${out}signed.json`, JSON.stringify(report, null, 1));
console.log(JSON.stringify({ times: report.times, bad: report.bad, errors: report.errors }, null, 1));
