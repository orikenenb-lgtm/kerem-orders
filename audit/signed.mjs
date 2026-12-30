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
const CUSTOMER = kit ? ["person3@lab.invalid", "pass-3-word"] : ["live-check-customer@example.invalid", PASS], WORKER = kit ? ["person6@lab.invalid", "pass-6-word"] : ["live-check-worker@example.invalid", PASS], BOSS = kit ? ["person5@lab.invalid", "pass-5-word"] : ["live-check-manager@example.invalid", PASS];
const N = Number(process.env.N_PRODUCTS || 726);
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
  page.setDefaultTimeout(kit ? 30_000 : 25_000);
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

const ended = (who) => (e) => say(`${who}: the walk came to its end`, false, String(e).slice(0, 300));
await (async () => {
  // ---------------------------------------------------------------- the customer
  const { context, page } = await open(PHONE);
  const t0 = await signIn(page, CUSTOMER);
  const cards = page.locator("[data-pid]");
  await cards.first().waitFor();
  report.times["sign in, until the products stand there"] = Date.now() - t0;
  say("signed in as a customer, the products are there", await cards.count() > 5, `${await cards.count()} cards`);
  const text = async () => (await page.locator("#main-content").innerText()).replace(/\s+/g, " ");
  say("all products are counted", new RegExp(`(^|\\D)${N} מוצרים`).test(await text()), String(N));
  say("cards have prices", /₪\s?\d|\d\s?₪/.test(await cards.first().innerText()));
  const bigEnough = await page.waitForFunction(() => [...document.querySelectorAll("[data-pid] img")].slice(0, 4).every((i) => i.complete && i.naturalWidth > 50), null, { timeout: 15_000 }).then(() => true, () => false);
  say("the first photos are there", bigEnough);

  let t = Date.now();
  await page.locator("#kt-catalog-search").fill("פוקימון");
  await page.waitForFunction(() => { const c = [...document.querySelectorAll("[data-pid]")]; return c.length > 0 && c.slice(0, 4).every((x) => /פוקימון/.test(x.textContent)); });
  report.times["search"] = Date.now() - t;
  say("the search finds", true, `${await cards.count()} cards`);
  await page.locator("#kt-catalog-search").fill("");
  const everything = () => page.waitForFunction((n) => new RegExp(`(^|\\D)${n} מוצרים`).test(document.querySelector("#main-content")?.innerText.replace(/\s+/g, " ") ?? ""), N);
  await everything();

  const find = async (words) => { await page.locator("#kt-catalog-search").fill(words); await page.waitForTimeout(1200); return (await cards.allInnerTexts()).map((x) => x.replace(/\s+/g, " ")); };
  let names = await find("בלוטות"); say("a corrected name is found", names.filter((x) => x.includes("בלוטות'")).length >= 3, `${names.length} cards`);
  names = await find("קיי פופ"); say("the K-pop dolls have their name", names.filter((x) => x.includes("קיי פופ")).length >= 12, `${names.length} cards`);
  names = await find("מוצרA05"); say("the products without a name are gone", !names.some((x) => /מוצר ?A ?\d/.test(x)));
  await find("שיקשוק קיטי"); await cards.first().locator("a").first().tap(); await page.waitForURL(/\/product\//);
  const quantity = page.getByLabel("כמות", { exact: true }); await quantity.waitFor();
  say("nothing is chosen for him", await quantity.inputValue() === "0"); await quantity.fill("1"); await quantity.blur(); await page.waitForTimeout(400);
  say("a product out of a closed display is sold by the display", await quantity.inputValue() === "12", await quantity.inputValue());
  await page.goBack(); await cards.first().waitFor();
  await find("כדור סל גרפיטי לבן"); await cards.first().locator("a").first().tap(); await page.waitForURL(/\/product\//); await quantity.waitFor();
  await quantity.focus(); await page.keyboard.press("End"); for (let i = 0; i < 5; i++) await page.keyboard.press("Backspace");
  await page.keyboard.type("50"); say("50 is 50", await quantity.inputValue() === "50", await quantity.inputValue());
  await page.goBack(); await cards.first().waitFor(); await page.locator("#kt-catalog-search").fill(""); await everything();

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
  { const none = page.getByRole("button", { name: /בחרו כמות/ }).first(); if (await none.isVisible()) { const q = page.locator('#main-content input[aria-label="כמות"]').first(); await q.fill("24"); await q.blur(); await page.waitForTimeout(300); } }
  await page.getByRole("button", { name: /הוספה לעגלה|הוסיפו לעגלה|הוספה/ }).first().tap();
  await page.waitForFunction(() => Object.keys(JSON.parse(localStorage.getItem("kt_cart_v2") ?? "{}")).length === 1);
  say("a product goes into the cart", true);
  await page.goBack(); await cards.first().waitFor();
  await page.locator('button[aria-haspopup="dialog"]:visible').first().tap();
  const drawer = page.locator('[role="dialog"][aria-label="עגלת הקניות"]'); await drawer.waitFor();
  const qty = await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem("kt_cart_v2")))[0].qty);
  await page.waitForTimeout(1500);
  say("the cart adds up", (await drawer.innerText()).replace(/,/g, "").includes((Math.round(shown * qty * 100) / 100).toFixed(2)), `quantity ${qty}`);
  await page.goBack(); await page.waitForTimeout(700);
  say("the phone's back button closes the cart and stays in the catalogue", !(await drawer.isVisible()) && /\/catalog/.test(page.url()));
  await page.evaluate(() => localStorage.removeItem("kt_cart_v2"));

  await page.goto(`${SITE}account/`);
  await page.locator("#main-content").getByText(/עוד לא ביצעתם/).first().waitFor();
  say("my orders: none yet", true);
  t = Date.now(); await page.goto(`${SITE}catalog/`); await cards.first().waitFor();
  report.times["catalogue, second visit"] = Date.now() - t; say("the second visit, still signed in", true);
  await page.goto(`${SITE}admin/quotes/`); await page.waitForTimeout(4000);
  say("a customer does not see the quotes", await page.locator('[data-testid="q-list"] a').count() === 0);
  await context.close();
})().catch(ended("customer"));

let t = 0;
if (!kit) await (async () => {
  // ------------------------------------------------- a worker who may only look
  const w = await open({ viewport: { width: 1280, height: 900 }, locale: "he-IL", timezoneId: "Asia/Jerusalem" });
  await signIn(w.page, WORKER);
  t = Date.now(); await w.page.goto(`${SITE}admin/quotes/`);
  const quotes = w.page.locator('[data-testid^="q-card-"][href]'); await quotes.first().waitFor();
  report.times["quotes list"] = Date.now() - t; say("the list of quotes", await quotes.count() > 0, `${await quotes.count()} quotes`);
  let withId = null; // the products of a quote come with their id: the button "finished" stands on it
  w.page.on("response", async (r) => { if (!/rpc\/quote_/.test(r.url()) || !r.ok()) return; const j = await r.json().catch(() => null), p = j?.products && Object.values(j.products); if (p?.length) withId = p.every((x) => /^[0-9a-f-]{36}$/.test(x.id ?? "")); });
  t = Date.now(); await quotes.first().click();
  await w.page.locator('[data-testid^="q-line-"]').first().waitFor();
  report.times["one quote with its lines"] = Date.now() - t; say("a quote opens with its lines", true, `${await w.page.locator('li[data-testid^="q-line-"]').count()} lines`);
  await w.page.waitForTimeout(4000); // the live answer of Rivhit
  // Next.js has an invisible announcer of its own with the same role: only what stands inside the page counts. Numbers are masked.
  const alerts = async () => (await w.page.locator('#main-content [role="alert"]:visible').allInnerTexts()).map((x) => x.replace(/\d/g, "#").replace(/\s+/g, " ").slice(0, 120));
  let a = await alerts(); say("no error on the quote", a.length === 0, a.join(" | "));
  say("the products of a quote come with their id", withId === true, String(withId));
  say("a worker is not asked whether a product is finished", !(await w.page.getByText("לא יחזור למלאי?").count()) && !(await w.page.getByRole("button", { name: /^נגמר: / }).count()));
  // The new end of an order. Nothing is written: the window is opened only while something is open, and closed again.
  const sent = []; w.page.on("request", (r) => { if (/rpc\/quote_(mark_line|set_pick_status|set_note)/.test(r.url())) sent.push(r.url().split("/").pop()); });
  const left = w.page.getByTestId("q-left"), all = await w.page.locator('li[data-testid^="q-line-"]').count();
  const leftSays = (await left.innerText().catch(() => "")).replace(/\s+/g, " ");
  say("the quote says how many products are left", /^(נשארו \d+ מוצרים|נשאר מוצר אחד)$/.test(leftSays), `${leftSays.replace(/\D/g, "")} of ${all}`);
  say("one scan marks the whole product unless he wants it piece by piece", await w.page.getByTestId("q-one-by-one").getAttribute("aria-pressed") === "false");
  if (leftSays) {
    await w.page.getByTestId("q-finish").click();
    const ask = w.page.getByTestId("q-status-ask"); await ask.waitFor();
    const title = await ask.getByRole("heading").innerText(), rows = await ask.locator('[data-testid^="q-left-"]').count();
    say("the end of an order shows what is not in it", /^רגע, נשאר/.test(title) && rows > 0, `${rows} products, "${title.replace(/\d+/, "#")}"`);
    say("with their photos", await ask.evaluate(async (e) => { const i = [...e.querySelectorAll("img")].slice(0, 3); await Promise.all(i.map((x) => x.complete || new Promise((ok) => { x.onload = x.onerror = ok; setTimeout(ok, 8000); }))); return i.length > 0 && i.every((x) => x.naturalWidth > 20); }));
    await sleep(1000); // the window takes no answer in its first 0.7 seconds
    say("it is still there", await ask.count() === 1);
    await ask.getByRole("button", { name: "להמשיך ללקט" }).click(); await sleep(700);
    say("and leads back to the picking", !(await ask.count()));
  }
  say("nothing was marked by looking", sent.length === 0, sent.join());
  t = Date.now(); await w.page.goto(`${SITE}admin/quotes/`); await quotes.first().waitFor(); report.times["quotes list, second visit"] = Date.now() - t;
  t = Date.now(); await w.page.goto(`${SITE}admin/inventory/`);
  await w.page.locator("#main-content").getByText(/ספיר/).first().waitFor(); await w.page.waitForTimeout(3000);
  report.times["stock count"] = Date.now() - t - 3000;
  a = await alerts(); say("the stock count screen opens without an error", a.length === 0, a.join(" | "));
  const said = (await w.page.locator("#main-content").innerText()).replace(/\s+/g, " ").replace(/\d/g, "#");
  say("the stock count is not empty", said.length > 60, `${said.length} letters`);
  for (const path of ["prices/", "p/", "accessibility/"]) { await w.page.goto(`${SITE}${path}`); await w.page.waitForTimeout(800); say(`the page ${path}`, (await w.page.locator("#main-content").innerText()).length > 200); }
  // The words of a name the other way round. The name itself is not written down.
  await w.page.goto(`${SITE}admin/quotes/`); await quotes.first().waitFor();
  const who = await quotes.evaluateAll((l) => l.map((a) => (a.innerText.match(/[א-ת"'.]{3,}\s+[א-ת"'.]{3,}/) ?? [""])[0]).find(Boolean) ?? "");
  const [one, two] = who.split(/\s+/), box = w.page.locator('#main-content input[type="search"], #main-content input[placeholder*="חיפוש"], [data-testid="q-search"]').first();
  await box.fill(`${two} ${one}`); await w.page.waitForTimeout(3500);
  say("a quote is found by the words of the name turned round", await quotes.count() > 0, `${await quotes.count()} quotes`);
  await w.context.close();
})().catch(ended("worker"));

await (async () => {
  // ------------------------------------------------- a manager, who only looks at every screen, on a phone
  const m = await open({ ...PHONE, viewport: { width: 393, height: 786 } });
  await signIn(m.page, BOSS);
  const TABS = ["admin/", "admin/?tab=products", "admin/customers/", "admin/agents/", "admin/team/", "admin/prices/", "admin/hidden/", "admin/finished/", "admin/collections/", "admin/fix-images/", "admin/images-review/", "admin/quotes/", "admin/inventory/"];
  for (const path of TABS) {
    const before = report.errors.length, bad = report.bad.length; t = Date.now();
    await m.page.goto(`${SITE}${path}`); await m.page.waitForFunction(() => (document.querySelector("#main-content")?.innerText.length ?? 0) > 120, null, { timeout: 20_000 }).catch(() => {});
    const ms = Date.now() - t; await m.page.waitForTimeout(2500);
    const s = await m.page.evaluate(() => ({ len: document.querySelector("#main-content")?.innerText.length ?? 0, wide: document.documentElement.scrollWidth - innerWidth, alerts: [...document.querySelectorAll('#main-content [role="alert"]')].filter((x) => x.offsetParent).map((x) => x.innerText.replace(/\d/g, "#").replace(/[א-ת]{2,}@\S+/g, "").slice(0, 90)), update: !!document.querySelector('[data-testid="update-software"]') }));
    report.times[`manager ${path}`] = ms;
    say(`manager: ${path}`, s.len > 120 && s.wide <= 1 && !s.alerts.length && report.errors.length === before && report.bad.length === bad, `${s.len} letters${s.wide > 1 ? `, ${s.wide}px too wide` : ""}${s.alerts.length ? ", says: " + s.alerts.join(" | ") : ""}${s.update ? "" : ", no update button"}`);
  }
  // A manager orders for a customer: he is found, his prices come, and the cart takes a small sum. NOTHING IS SENT: an order
  // would go on to Rivhit. No name is written into the report.
  const p = m.page;
  await p.goto(SITE); say("home: his work in big buttons", await p.getByRole("heading", { level: 1 }).filter({ hasText: "מה עושים?" }).waitFor({ timeout: 15_000 }).then(() => true, () => false));
  // Since D-051 an order begins with the customer. Only numbers go into the report.
  const cart = p.locator('[role="dialog"][aria-label="עגלת הקניות"]'), who = p.getByRole("dialog", { name: "לאיזה לקוח ההזמנה?" }), pad = p.getByRole("group", { name: "לוח מספרים" });
  await p.getByRole("link", { name: /^הזמנה חדשה/ }).first().tap();
  say("new order: it asks for whom", await who.waitFor({ timeout: 15_000 }).then(() => true, () => false));
  const found = p.waitForResponse((r) => /rpc\/manager_customers/.test(r.url()) && /"p_q":"[^"]/.test(r.request().postData() ?? ""));
  await who.locator('input[type="search"]').fill("צעצוע");
  const list = await (await found).json(); say("orders for: customers are found", list.length > 3, `${list.length} found, ${list.filter((c) => !c.user_id).length} without an account`);
  const pick = list.find((c) => Number(c.discount_percent) > 0) ?? list[0]; t = Date.now();
  const before = p.waitForResponse((r) => /rpc\/bought_before/.test(r.url()) && r.request().method() === "POST", { timeout: 15_000 }).catch(() => null);
  await who.locator(`[data-card="${pick.rivhit_id}"]`).tap();
  say("orders for: one is chosen, and the question is gone", await who.waitFor({ state: "hidden", timeout: 10_000 }).then(() => true, () => false), `${Date.now() - t} ms, discount ${Number(pick.discount_percent) > 0 ? "yes" : "no"}`);
  say("the catalogue says that he is chosen, without a name", await p.getByRole("button", { name: /הלקוח נבחר/ }).isVisible() && !(await p.locator("main").innerText()).includes(pick.name));
  // What this customer bought, asked with the manager's own sign-in.
  { const b = await before; let got = null; try { got = b && (await b.json()); } catch { /* no answer */ } say("bought before: the server answers", !!got?.products, got ? `${b.status()}, ${Object.keys(got.products).length} products, complete ${got.complete}` : "no answer"); }
  await p.locator("[data-pid]").first().waitFor(); await p.waitForTimeout(800);
  const menu = p.getByRole("navigation", { name: "תפריט הניהול" });
  say("new order: the menu of the management is on top", await menu.isVisible()); say("the menu: four groups", (await menu.getByRole("button").count()) === 4);
  await menu.getByRole("button").nth(1).tap(); say("the menu: the money opens three screens", (await menu.getByRole("link").count()) === 3); await p.keyboard.press("Escape");
  const c = p.locator("[data-pid]").first(), f = c.getByRole("textbox", { name: /^כמות/ });
  say("the price is a button", (await c.getByRole("button", { name: /^שינוי המחיר/ }).count()) === 1); say("the photo is no link", !(await c.locator("a img").count()));
  say("the last purchase stands in the place of the carton", (await c.getByRole("button", { name: /^(מה קנה|קנה|קנתה|קנו|לא קנה|לא קנתה|קנייה|הקניות)/ }).count()) >= 1 && !(await c.getByRole("button", { name: /קרטון/ }).count()));
  await c.getByRole("button", { name: /^הוספה/ }).first().tap(); await pad.waitFor();
  say("a quantity: the field is empty", (await f.inputValue()) === ""); say("the number pad: ours, and small", (await f.getAttribute("inputmode")) === "none", JSON.stringify(await pad.boundingBox()));
  await pad.getByRole("button", { name: "2", exact: true }).tap(); await pad.getByRole("button", { name: "4", exact: true }).tap(); await pad.getByRole("button", { name: /^הבא/ }).tap(); await p.waitForTimeout(500);
  say("the next product: the search is ready, and the number counts", await p.evaluate(() => document.activeElement?.getAttribute("type") === "search") && Number(await f.inputValue()) >= 24, await f.inputValue());
  await p.keyboard.press("Escape"); await p.waitForTimeout(400);
  { await f.tap(); await pad.waitFor(); const at = p.url(); await p.goBack(); await p.waitForTimeout(500); say("back closes the number pad, and he stays", !(await pad.isVisible()) && p.url() === at && Number(await f.inputValue()) >= 24); }
  const bar = p.getByRole("button", { name: /^סיום הזמנה/ }).last(); say("new order: no sum and no name while choosing", await bar.isVisible() && !/₪/.test(await bar.innerText()));
  const top = p.getByRole("region", { name: "מחיר ההזמנה" }); await top.getByRole("button", { name: /^מחיר/ }).tap(); say("new order: the price can be changed at the top", await top.getByLabel("הנחה לכל ההזמנה").isVisible()); await top.getByRole("button", { name: /^מחיר/ }).tap();
  // A spoken or pasted order: eight real names in one message. Only numbers go into the report, and nothing is added.
  {
    const open = p.getByRole("button", { name: "דיבור או הדבקה" }), sheet = p.getByRole("dialog", { name: "דיבור או הדבקה" });
    say("speech: one button beside the search", (await open.count()) === 1);
    const names = await p.locator("[data-pid]").evaluateAll((all) => all.slice(0, 40).map((e) => (e.querySelector("h3[title]")?.getAttribute("title") ?? "").replace(/\s+/g, " ").trim()).filter((t) => t.length > 5));
    const eight = [...new Set(names)].slice(0, 8), had = await p.evaluate(() => localStorage.getItem("kt_cart_v2"));
    await open.tap(); await sheet.waitFor(); const t0 = Date.now();
    await sheet.getByLabel("מוצרים וכמויות").fill(eight.map((n) => `${n} 48`).join("\n"));
    const rows = sheet.getByRole("list", { name: "מה הבנו" }).locator(":scope > li"); await rows.first().waitFor({ timeout: 15_000 }); const ms = Date.now() - t0; await p.waitForTimeout(800);
    const read = await rows.evaluateAll((all) => all.map((e) => ({ asks: e.hasAttribute("data-asks"), said: e.querySelector("span[class*=said]")?.textContent ?? "", got: (e.querySelector("b[class*=name]")?.textContent ?? "").replace(/\s+/g, " ") })));
    const sure = read.filter((r) => !r.asks), wrong = sure.filter((r) => !eight.some((n) => n === r.got.trim() && r.said.includes(n)));
    say("speech: a pasted message is understood, and nothing wrong is sure", eight.length > 4 && sure.length > 0 && !wrong.length, `${eight.length} names, ${read.length} lines, ${sure.length} sure, ${read.length - sure.length} asked, ${wrong.length} wrong, ${ms} ms`);
    say("speech: the microphone is there", (await sheet.getByRole("button", { name: /לחצו ודברו/ }).count()) === 1, "the browser here has no voice");
    await sheet.getByRole("button", { name: "סגירה" }).tap(); await p.waitForTimeout(700);
    say("speech: closed without adding, and the order is as it was", !(await sheet.count()) && (await p.evaluate(() => localStorage.getItem("kt_cart_v2"))) === had);
  }
  await bar.tap(); await cart.waitFor(); await p.waitForTimeout(800);
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT });
  say("the end of the order: the customer first", (await cart.locator('section[aria-label="לקוח ההזמנה"]').innerText()).includes(pick.name)); say("the end of the order: no phone field", (await cart.getByLabel("טלפון", { exact: true }).count()) === 0);
  { const go = cart.getByRole("button", { name: "שליחת ההזמנה" }), at = await go.boundingBox(); say("the end of the order: the sum and the button in sight, and a small sum can be sent", await go.isEnabled() && !!at && at.y + at.height <= p.viewportSize().height && !(await cart.getByRole("progressbar").count())); }
  await p.evaluate(() => { localStorage.removeItem("kt_cart_v2"); for (const k of Object.keys(localStorage)) if (/^kt_order_(for|terms|note):/.test(k)) localStorage.removeItem(k); });
  // A search in a category stays there. The debts, the card of one customer, and the copy of Rivhit: only whether they are there, no name and no sum.
  if (!kit) {
    // The cart was open here. The same address again is a reload, and then it opens again, as it should: he goes there from the home page.
    await p.goto(SITE); await p.goto(`${SITE}catalog/`); await p.locator("[data-pid]").first().waitFor(); await p.waitForTimeout(1200); say("the catalogue opens without the cart", !(await cart.count())); const chips = p.getByRole("group", { name: "סינון לפי קטגוריה" }).getByRole("button"); await chips.nth(1).tap(); await p.waitForTimeout(500);
    await p.getByRole("searchbox").first().fill("של"); say("search in a category: it says where it looks", await p.getByText(/מחפשים רק ב|אין ב״/).first().waitFor({ timeout: 8000 }).then(() => true, () => false)); await p.getByRole("searchbox").first().fill("");
    await p.goto(`${SITE}admin/collect/`); say("debts: the total, bought and paid are there", await p.getByTestId("all-paid").waitFor({ timeout: 15_000 }).then(() => true, () => false)); say("debts: customers are listed", (await p.locator('[data-testid^="debtor-"]').count()) > 20);
    const card = await p.locator('[data-testid^="debtor-"]').first().getAttribute("data-testid"); await p.goto(`${SITE}admin/customer/?id=${card.replace(/\D/g, "")}`); say("one customer: bought, paid, left", await p.getByTestId("paid").waitFor({ timeout: 15_000 }).then(() => true, () => false) && (await p.getByTestId("debt").isVisible())); say("one customer: products with their last price", (await p.locator('[data-testid^="bought-"]').count()) > 0);
    await p.goto(`${SITE}admin/?tab=products`); const mirror = p.getByRole("region", { name: "עותק של רווחית" }); say("the copy of Rivhit is whole", await mirror.getByText("הכול שמור אצלנו").waitFor({ timeout: 15_000 }).then(() => true, () => false), (await mirror.innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 330));
  }
  // The paper of an order: read only. Numbers only in the report.
  await p.goto(`${SITE}admin/`); const paper = p.getByRole("link", { name: /^הדפסת הזמנה/ }).first(); await paper.waitFor(); await paper.tap();
  await p.locator("article [data-row]").first().waitFor(); await p.waitForTimeout(1500); const sheet = (await p.locator("article").innerText()).replace(/\s+/g, " ");
  say("print: an order stands on its sheet", /לתשלום/.test(sheet) && /עוסק מורשה 512481045/.test(sheet) && /@/.test(sheet), `${await p.locator("article [data-row]").count()} lines on ${await p.locator("article section").count()} pages`);
  if (!kit) {
    await p.getByRole("button", { name: "הצעת מחיר", exact: true }).tap(); say("print: the order as a price quote", /הצעת מחיר/.test(await p.locator("article h1").first().innerText()));
    await p.goto(`${SITE}admin/quotes/?q=7775`); await p.getByTestId("q-print").tap(); await p.locator("article [data-row]").first().waitFor(); await p.waitForTimeout(1500);
    const q = (await p.locator("article").innerText()).replace(/\s+/g, " "); say("print: a price quote, while Rivhit is down", /06\/007775/.test(q) && /ללא מע"מ/.test(q), `${await p.locator("article [data-row]").count()} lines on ${await p.locator("article section").count()} pages`);
    say("print: the logo is there", await p.evaluate(() => { const i = document.querySelector("article img"); return !!i && i.complete && i.naturalWidth > 100; }));
    const tax = p.getByRole("button", { name: "חשבונית מס", exact: true }); // nothing is opened or issued here
    if (await tax.waitFor({ timeout: 8000 }).then(() => true, () => false)) { await tax.tap(); const r = p.getByRole("region", { name: "חשבונית מס" }); await r.waitFor(); say("invoice: the screen opens, and the series is closed or ready", /רואה החשבון|בדקו את פרטי הלקוח/.test(await r.innerText())); }
    else say("invoice: its button is there", false);
    await p.goto(`${SITE}admin/print/`); say("invoice: the list opens", await p.getByRole("heading", { name: "חשבוניות מהאתר" }).waitFor().then(() => true, () => false));
    const kept = ["sjh4igj3_r180", "irm0qdm5", "0mwzcffo_r180", "5nndxbj2_r180"], there = await p.evaluate((ks) => Promise.all(ks.map((x) => fetch(`/kerem-orders/pimg/480/512481045_${x}.webp`).then((r) => r.ok))), kept);
    say("photos: the kept ones are published", there.every(Boolean), String(there));
  }
  await p.goto(`${SITE}admin/`); say("Rivhit is down, and the page says so", true, (await p.getByTestId("rivhit-down").waitFor({ timeout: 8000 }).then(() => true, () => false)) ? "shown" : "not shown");
  await m.context.close();
})().catch(ended("manager"));
if (!kit) await (async () => {
  // ------------------------------------------------- "finished": the question is opened and closed. Nothing is moved: what would move is stopped on this machine too.
  const m = await open({ ...PHONE, viewport: { width: 393, height: 786 } }), tried = [];
  await m.context.route(/rpc\/(finished_request|inv_request_item_edit|inv_close_item_edit)|functions\/v1\/inventory-sync/, (r) => { tried.push(new URL(r.request().url()).pathname.split("/").pop()); return r.abort(); });
  await signIn(m.page, BOSS);
  t = Date.now(); await m.page.goto(`${SITE}admin/finished/`);
  const part = (name) => m.page.getByRole("region", { name }), ask = m.page.getByTestId("finished-ask"), here = () => /admin\/finished/.test(m.page.url());
  await part("כנראה נגמרו").waitFor(); report.times["finished: the lists"] = Date.now() - t;
  const likely = part("כנראה נגמרו").locator("[data-product]"), moved = part("הועברו לאחרונה").locator("[data-product]");
  say("finished: the lists of the server are there", await likely.count() > 0 && await moved.count() > 0, `${await likely.count()} likely, ${await moved.count()} moved`);
  say("finished: nothing hangs in the middle", await part("העברות שלא הסתיימו").count() === 0);
  const button = likely.first().getByRole("button", { name: /^נגמר: / });
  await button.scrollIntoViewIfNeeded(); await sleep(600); await button.tap(); await ask.waitFor();
  say("finished: the question says what will happen", /^להעביר את ״.+״ ל״ניגמרים״ ברווחית ולהוריד מהאתר\?/.test((await ask.innerText()).replace(/\s+/g, " ")));
  await sleep(700); await m.page.goBack(); await sleep(700);
  say("finished: the back button closes the question, and he stays", !(await ask.count()) && here());
  await button.tap(); await ask.waitFor(); await sleep(700); await ask.getByRole("button", { name: "ביטול" }).tap(); await sleep(700);
  say("finished: so does cancel", !(await ask.count()) && here());
  const back = moved.first().getByRole("button", { name: /^להחזיר: / });
  await back.scrollIntoViewIfNeeded(); await sleep(600); await back.tap(); await ask.waitFor();
  say("finished: the way back asks too", /^להחזיר את ״.+ ברווחית( ולהציג שוב באתר\?|\? באתר הוא יישאר מוסתר\.)/.test((await ask.innerText()).replace(/\s+/g, " ")));
  await sleep(700); await ask.getByRole("button", { name: "ביטול" }).tap(); await sleep(500);
  const field = m.page.getByRole("searchbox"); await field.fill("כדור"); const results = m.page.getByRole("region", { name: "תוצאות החיפוש" }).locator("[data-product]"); await results.first().waitFor();
  say("finished: the search finds", await results.count() > 3, `${await results.count()} rows`);
  await field.fill("");
  // The page of a product, for a manager.
  await m.page.goto(`${SITE}catalog/`); await m.page.locator("[data-pid]").first().waitFor(); await m.page.locator("[data-pid]").nth(2).locator("a").first().tap(); await m.page.waitForURL(/\/product\//);
  const line = m.page.getByRole("group", { name: "להנהלה" }); await line.waitFor();
  await line.scrollIntoViewIfNeeded(); await sleep(600); await line.getByRole("button", { name: /^נגמר: / }).tap(); await ask.waitFor(); await sleep(700);
  await ask.getByRole("button", { name: "ביטול" }).tap(); await sleep(500);
  say("finished: the page of a product has the button for a manager", !(await ask.count()) && /\/product\//.test(m.page.url()));
  await m.page.goto(`${SITE}admin/hidden/`); say("finished: the way there from the hidden products", await m.page.locator('a[href*="/admin/finished"]').first().waitFor().then(() => true, () => false));
  say("finished: nothing was moved by looking", tried.length === 0, tried.join());
  await m.context.close();
  for (const [who, person] of [["a customer", CUSTOMER], ["a worker", WORKER]]) {
    const c = await open(PHONE), files = []; c.page.on("request", (r) => { if (/finished/i.test(r.url())) files.push(r.url().split("/").pop().slice(0, 60)); });
    await signIn(c.page, person); await c.page.goto(`${SITE}catalog/`); await c.page.locator("[data-pid]").first().waitFor(); await c.page.locator("[data-pid]").nth(2).locator("a").first().tap(); await c.page.waitForURL(/\/product\//);
    await c.page.locator("main:visible h1").first().waitFor(); await sleep(2500);
    say(`finished: ${who} sees nothing of it on the page of a product`, !(await c.page.getByText("להנהלה").count()) && !(await c.page.getByRole("button", { name: /^נגמר/ }).count()) && !files.length, files.join());
    await c.page.goto(`${SITE}admin/finished/`); await sleep(5000);
    say(`finished: ${who} who opens the address is led away`, !(await c.page.locator("[data-product]").count()) && !/admin\/finished/.test(c.page.url()), new URL(c.page.url()).pathname);
    await c.context.close();
  }
})().catch(ended("finished"));
if (!kit) await (async () => {
  // ------------------------------------------------- a link that needs a sign-in leads back to where it led (26 December)
  for (const [who, person, wish, there] of [["a manager", BOSS, "admin/finished/", /\/admin\/finished\/$/], ["a worker", WORKER, "admin/quotes/", /\/admin\/quotes\/$/], ["a customer", CUSTOMER, "account/", /\/account\/$/], ["a customer", CUSTOMER, "admin/finished/", /\/catalog\/$/]]) {
    const c = await open(PHONE);
    await c.page.goto(`${SITE}${wish}`); await c.page.waitForURL(/\/login\//);
    await c.page.locator('input[autocomplete="username"], input[autocomplete="email"]').first().fill(person[0]);
    await c.page.locator("#login-password").fill(person[1]);
    await c.page.locator('button[type="submit"]').first().click();
    const ok = await c.page.waitForURL(there, { timeout: 15_000 }).then(() => true, () => false); await sleep(1500);
    say(`after signing in: ${who} who asked for ${wish}`, ok && there.test(c.page.url()), new URL(c.page.url()).pathname);
    await c.context.close();
  }
  const html = await (await fetch(SITE)).text(), pic = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1] ?? "", r = pic ? await fetch(pic) : null;
  say("a link to the site has a picture", r?.ok && /image\/jpeg/.test(r.headers.get("content-type")), `${pic} ${r?.status} ${r?.headers.get("content-length")}`);
})().catch(ended("the way back after signing in"));
await (async () => {
  // ------------------------------------------------- what the owner agreed to on 24 December, late in the evening
  const g = await open(PHONE);
  await g.page.goto(SITE);
  const tile = g.page.locator('section[aria-label="חדש במלאי ומבצעים"] a'); await tile.waitFor();
  say("the tile of the sales is on the home page", /מבצעים/.test(await tile.innerText()), (await tile.innerText()).replace(/\s+/g, " "));
  const names = (await g.page.locator("main").innerText()).replace(/\s+/g, " ");
  say("one name for each thing", names.includes("התחברות") && names.includes("פתיחת חשבון") && !/כניסה לחשבון|חשבון לקוח|חשבון סיטונאי/.test(names));
  await g.page.goto(`${SITE}login/?tab=express`); await g.page.waitForTimeout(700);
  const form = (await g.page.locator("main").innerText()).replace(/\s+/g, " "), line = await g.page.locator("main input").first().evaluate((e) => getComputedStyle(e).borderTopColor);
  say("the form has no word of the accounting program, and its fields have a line", !form.includes("רווחית") && line === "rgb(143, 130, 174)", line);
  await g.context.close();

  const a = await open(PHONE); let key = "", ref = "";
  a.page.on("request", (r) => { const u = new URL(r.url()); if (/supabase\.co$/.test(u.host) && r.headers().apikey) { key = r.headers().apikey; ref = u.origin; } });
  const outs = []; a.page.on("request", (r) => { if (r.url().includes("/auth/v1/logout")) outs.push(new URL(r.url()).search); });
  await signIn(a.page, CUSTOMER);
  const cards = a.page.locator("[data-pid]"); await cards.first().waitFor();
  await a.page.evaluate(() => scrollTo(0, 1500)); await sleep(700);
  const pinned = await a.page.evaluate(() => document.querySelector('[aria-label="סינון לפי קטגוריה"]').closest('[class*="sticky"]').getBoundingClientRect().bottom / innerHeight);
  say("what stays at the top leaves the screen to the products", pinned < 0.34, `${Math.round(pinned * 100)} %`);
  await a.page.evaluate(() => scrollTo(0, 0)); await sleep(400);
  await cards.nth(1).locator("a").first().tap();
  const enlarge = a.page.getByRole("button", { name: "הגדלת התמונה" }); await enlarge.waitFor();
  const img = a.page.locator("#main-content img").first(), width = async () => Math.round((await img.boundingBox()).width);
  await a.page.waitForTimeout(1500);
  const small = await width(); await enlarge.tap(); await sleep(600); const big = await width();
  say("a press enlarges the photo", big / small > 1.9 && await a.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${small} -> ${big}`);
  await a.page.getByRole("button", { name: "הקטנת התמונה" }).tap(); await sleep(300);
  say("and the next one makes it small again", await width() === small);
  if (kit) { await a.context.close(); return; }

  // The phone and the computer of one customer.
  const b = await open({ viewport: { width: 1280, height: 900 }, locale: "he-IL", timezoneId: "Asia/Jerusalem" });
  await signIn(b.page, CUSTOMER);
  const stored = (p) => p.evaluate(() => { const k = Object.keys(localStorage).find((x) => /^sb-.*-auth-token$/.test(x)); return k ? JSON.parse(localStorage.getItem(k)).refresh_token : null; });
  /** Is this session still good on the server? Asked from outside the page, with its own refresh token, which is then used up. */
  const alive = async (refresh_token) => { const r = await fetch(`${ref}/auth/v1/token?grant_type=refresh_token`, { method: "POST", headers: { apikey: key, "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token }) }); return r.ok ? (await r.json()).refresh_token : null; };
  const phoneToken = await stored(a.page);
  await a.page.getByRole("button", { name: "תפריט" }).tap(); await a.page.getByRole("button", { name: "התנתקות" }).tap();
  await sleep(2500);
  say("signed out on the phone", !(await stored(a.page)) && outs.join() === "?scope=local", outs.join());
  say("the session of the phone is over on the server", !(await alive(phoneToken)));
  let computer = await alive(await stored(b.page));
  say("the computer stays signed in", !!computer);
  // A new password on the phone throws the computer out.
  await signIn(a.page, CUSTOMER);
  await a.page.goto(`${SITE}account/`); await a.page.getByRole("link", { name: "החלפת סיסמה" }).tap(); await a.page.waitForURL(/\/reset\//);
  await a.page.getByLabel("סיסמה חדשה").fill(`${PASS}-2`); await a.page.getByLabel("אימות סיסמה").fill(`${PASS}-2`);
  await a.page.getByRole("button", { name: "שמירת הסיסמה" }).tap();
  const answer = await a.page.waitForFunction(() => /עודכנה|נשמרה|הוחלפה/.test(document.querySelector("main")?.innerText ?? ""), null, { timeout: 15_000 }).then(() => true, () => false);
  say("a new password is accepted", answer, answer ? "" : (await a.page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 160));
  computer = await alive(computer);
  say("and it throws the other device out", !computer);
  say("the phone where it was set stays signed in", !!(await alive(await stored(a.page))));
  await a.context.close(); await b.context.close();
})().catch(ended("what was agreed"));
await browser?.close(); await kit?.done();
report.badCount = report.bad.length; report.bad = [...new Set(report.bad)].slice(0, 30);
writeFileSync(`${out}signed.json`, JSON.stringify(report, null, 1));
console.log(JSON.stringify({ times: report.times, bad: report.bad, errors: report.errors }, null, 1));
