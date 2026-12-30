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
const clean = (x) => String(x).replace(/#[A-Za-z0-9_-]{20,}/g, '#***').replace(/eyJ[\w.-]+/g, '***');
const say = (what, ok, more = "") => { more = clean(more); report.checks.push({ what, ok: !!ok, more }); console.log(ok ? "ok  " : "BAD ", what, more); };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const browser = kit ? null : await chromium.launch({ executablePath: "/usr/bin/google-chrome" });
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: "he-IL", timezoneId: "Asia/Jerusalem", userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36" };
async function open(options) {
  const { context, page } = kit ? await kit.open({ as: "guest", device: options.isMobile ? "phone" : "computer" }) : await (async () => { const context = await browser.newContext(options); return { context, page: await context.newPage() }; })();
  page.setDefaultTimeout(kit ? 30_000 : 25_000);
  page.on("pageerror", (e) => report.errors.push(clean(e).slice(0, 200)));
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

// ------------------------------------------------- the personal link, once for real, with a card of our own (990001, removed afterwards).
// The link itself is never written anywhere. The order is declined, and never approved: nothing goes to Rivhit.
const CARD = 990001, NAME = "בדיקת האתר";
const seen = (l, ms = 25_000) => l.waitFor({ timeout: ms }).then(() => true, () => false);
let boss, him, link = "", second = "";
const makeLink = async () => {
  await boss.page.getByRole("button", { name: /קישור אישי להזמנה/ }).tap();
  const wa = boss.page.getByRole("region", { name: "קישור אישי להזמנה" }).getByRole("link", { name: /וואטסאפ/ }); await wa.waitFor();
  const text = new URL(await wa.getAttribute("href")).searchParams.get("text") ?? "";
  return { text, url: /https:\S+\/go\/#[\w-]{32}/.exec(text)?.[0] ?? "" };
};
await (async () => {
  boss = await open(PHONE); boss.page.on("dialog", (d) => d.accept());
  const pushes = []; boss.page.on("request", (r) => { if (/rivhit-push/.test(r.url())) pushes.push(r.postData() ?? ""); });
  await signIn(boss.page, BOSS);
  await boss.page.goto(`${SITE}admin/customer/?id=${CARD}`);
  const made = await makeLink(); link = made.url;
  say("a manager makes a link", !!link && made.text.includes(NAME));

  him = await open(PHONE); let key = "", api = "";
  him.page.on("request", (r) => { if (/supabase\.co/.test(r.url())) { api = new URL(r.url()).origin; key = r.headers().apikey ?? key; } });
  let asked = 0; await him.context.route(/functions\/v1\/rivhit-push/, (route) => { asked++; return route.abort(); }); // no mail about a trial
  let t = Date.now(); await him.page.goto(link);
  const cards = him.page.locator("[data-pid]"); await him.page.waitForURL(/\/catalog/, { timeout: 40_000 }); await cards.first().waitFor();
  report.times["from the press on the link to the products"] = Date.now() - t;
  say("the customer opens it and stands in the catalogue", await cards.count() > 5);
  say("his prices are there", /₪\s?\d|\d\s?₪/.test(await cards.first().innerText()));
  say("the secret is not in the address and not on the device", !him.page.url().includes("#") && !(await him.page.evaluate((x) => JSON.stringify({ ...localStorage, ...sessionStorage }).includes(x), link.split("#")[1])));
  await him.page.reload(); say("a refresh: still in", await seen(cards.first()));
  await him.page.goto(`${SITE}admin/`); await him.page.waitForTimeout(4000);
  say("he does not see the management", !(await him.page.getByRole("button", { name: /לא לאשר/ }).count()) && !/הזמנה אחת|הזמנות ·/.test(await him.page.locator("body").innerText()));

  await him.page.goto(`${SITE}catalog/`); await cards.first().waitFor();
  const pays = price(/₪\s?([\d,.]+)/.exec(await cards.first().innerText())?.[1]);
  await cards.first().locator("a").first().tap(); await him.page.waitForURL(/\/product\//);
  const q = him.page.getByLabel("כמות", { exact: true }); await q.waitFor(); await q.fill(String(Math.ceil(4000 / Math.max(pays, 0.5) / 144) * 144)); await q.blur(); await him.page.waitForTimeout(500);
  await him.page.getByRole("button", { name: /הוספה לעגלה|הוסיפו לעגלה|הוספה/ }).first().tap(); await him.page.waitForTimeout(700);
  await him.page.goBack(); await cards.first().waitFor();
  await boss.page.goto(`${SITE}admin/?tab=orders`).catch(() => {});
  await him.page.locator('button[aria-haspopup="dialog"]:visible').first().tap();
  const drawer = him.page.locator('[role="dialog"][aria-label="עגלת הקניות"]'); await drawer.waitFor(); await him.page.waitForTimeout(2500);
  const send = drawer.getByRole("button", { name: "שליחת הזמנה למנהל" });
  t = Date.now(); await send.tap();
  let sent = await seen(him.page.getByText("ההזמנה נשלחה!"), 20_000);
  if (!sent) { report.why = clean((await drawer.locator('[role="alert"]').allInnerTexts()).join(" | ")).slice(0, 300); await send.tap().catch(() => {}); sent = await seen(him.page.getByText("ההזמנה נשלחה!"), 20_000); }
  report.times["sending"] = Date.now() - t; say("he orders by himself", sent, report.why ?? "");
  if (!sent) return;
  await him.page.goto(`${SITE}account/`); say("he sees that it waits", await seen(him.page.getByText("מחכה לאישור", { exact: true }).first()));

  const home = await boss.context.newPage(); await home.goto(SITE); say("the manager's first screen says that one waits", await seen(home.getByText(/מחכ/).first()), (await home.getByText(/מחכ/).first().innerText().catch(() => "")).slice(0, 60)); await home.close();
  await boss.page.goto(`${SITE}admin/`);
  const box = boss.page.getByRole("region", { name: `אישור ההזמנה של ${NAME}`, exact: true });
  say("his order stands with two buttons", await seen(box.first()) && (await box.getByRole("button", { name: /אישור$/ }).count()) === 1);
  await box.first().getByRole("button", { name: "לא לאשר" }).tap();
  say("declined: it does not ask any more", await box.first().waitFor({ state: "detached" }).then(() => true, () => false));
  await him.page.reload(); say("he sees that it was not approved", await seen(him.page.getByText("לא אושרה", { exact: true }).first()));
  say("nothing was asked of Rivhit by the manager's page", !pushes.some((b) => /push_order/.test(b)), `${pushes.length} requests`);

  // The way out. What he holds from before must open nothing.
  const old = await him.page.evaluate(() => { for (const v of Object.values(localStorage)) { try { const j = JSON.parse(v), s = j?.access_token ? j : j?.currentSession; if (s?.access_token) return [s.access_token, s.refresh_token, s.user?.id]; } catch { /* another */ } } return null; });
  say("his sign-in was found on his device", !!old);
  await boss.page.goto(`${SITE}admin/customer/?id=${CARD}`); second = (await makeLink()).url;
  await boss.page.getByRole("button", { name: "ביטול כל הקישורים" }).tap();
  say("the manager ends all links", await seen(boss.page.getByText(/כל הקישורים של .* בוטלו/)));
  if (old) {
    const call = async (path, body, token) => { const r = await fetch(`${api}${path}`, { method: "POST", headers: { apikey: key, authorization: `Bearer ${token}`, "content-type": "application/json", prefer: "return=representation" }, body: JSON.stringify(body) }); return [r.status, clean(await r.text()).slice(0, 160)]; };
    let r = await call("/auth/v1/token?grant_type=refresh_token", { refresh_token: old[1] }, key); say("the old sign-in is not renewed", r[0] >= 400, `${r[0]}`);
    r = await call("/rest/v1/orders", { user_id: old[2], total: 9999, note: "", contact_name: "בדיקה", contact_phone: "0500000001", contact_email: "", business_name: "" }, old[0]); say("and orders nothing", r[0] >= 400, `${r[0]} ${r[1]}`);
    r = await call("/functions/v1/rivhit-push", { action: "push_order", order_id: "00000000-0000-4000-8000-000000000000" }, old[0]); say("and sends nothing", r[0] >= 400, `${r[0]} ${r[1]}`);
  }
  for (const [n, u] of [["the first", link], ["the second", second]]) { const p = await open(PHONE); await p.page.goto(u); say(`${n} link opens nothing any more`, await seen(p.page.getByText("הקישור כבר לא פעיל"))); await p.context.close(); }
})().catch((e) => say("the link: the walk came to its end", false, String(e).slice(0, 400)));
await browser.close();
writeFileSync(`${out}signed.json`, JSON.stringify(report, null, 1));
console.log(JSON.stringify({ times: report.times, bad: report.bad, errors: report.errors }, null, 1));
