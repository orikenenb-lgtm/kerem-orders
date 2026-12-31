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
  page.on("request", (r) => { apikey ||= r.headers().apikey ?? ""; });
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
let apikey = "";
/** Asks the database as the person of this page; only the status is kept. */
const ask = (page, path, body) => page.evaluate(async ([path, body, apikey]) => {
  const key = Object.keys(localStorage).find((k) => /^sb-.*-auth-token$/.test(k)), token = JSON.parse(localStorage.getItem(key)).access_token;
  return (await fetch(`https://${/^sb-(.*)-auth-token$/.exec(key)[1]}.supabase.co/rest/v1/${path}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", apikey, Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined })).status;
}, [path, body, apikey]);
const price = (s) => Number((s ?? "").replace(/[^\d.]/g, ""));

// ------------------------------------------------- invoices and credit notes, up to the last press. Nothing is issued: a press that got
// through by mistake is stopped here, before it leaves the browser. No names, sums or numbers of documents are written down.
const seen = (l, ms = 25_000) => l.waitFor({ timeout: ms }).then(() => true, () => false);
let pressed = 0;
const boss = await open(PHONE), p = boss.page, main = p.locator("main");
try {
  await boss.context.route(/functions\/v1\/documents/, (r) => { if (/"action":"issue"|"action":"close"/.test(r.request().postData() ?? "")) { pressed++; return r.abort(); } return r.continue(); });
  await signIn(p, BOSS);
  let t = Date.now();
  await p.goto(`${SITE}admin/documents/`);
  const row = main.locator('[data-testid^="doc-1-"]');
  say("documents: the list opens", await seen(row.first()), `${Date.now() - t} ms, ${await main.locator('[data-testid^="doc-"]').count()} rows`);
  say("documents: issuing is on", !(await main.getByText("ההוצאה מהאתר כבויה").count()));
  await p.getByRole("button", { name: "זיכויים", exact: true }).tap();
  say("documents: only credit notes", await seen(main.locator('[data-testid^="doc-3-"]').first()) && (await sleep(1500), await row.count()) === 0);
  await p.getByRole("button", { name: "חשבוניות", exact: true }).tap(); await row.first().waitFor(); await sleep(1500);
  // One that may be corrected: not cancelled and not paid.
  let fix = null, looked = 0;
  for (const id of (await row.evaluateAll((x) => x.map((e) => e.getAttribute("data-testid").slice(4)))).slice(0, 8)) {
    looked++; t = Date.now();
    await p.goto(`${SITE}admin/documents/?doc=${id}`);
    const paper = p.getByTestId("doc-paper");
    if (looked === 1) { const ok = await seen(paper, 40_000); say("one invoice: opens from Rivhit", ok, `${Date.now() - t} ms`); say("one invoice: the paper is Rivhit's own", ok && (await paper.getAttribute("href") ?? "").startsWith("https://api.rivhit.co.il/")); } else await seen(paper, 40_000);
    if (await main.getByRole("link", { name: /תיקון החשבונית/ }).count()) { fix = id; break; }
  }
  say("one invoice may be corrected", !!fix, `looked at ${looked}`);
  if (fix) {
    await main.getByRole("link", { name: /תיקון החשבונית/ }).tap();
    say("correction: its lines are there", await seen(p.getByTestId("doc-row").first(), 40_000), `${await p.getByTestId("doc-row").count()} lines`);
    const sum = price(await p.getByTestId("doc-total").textContent());
    await p.getByTestId("doc-next").tap();
    say("correction: the check shows the same sum", await seen(p.getByTestId("doc-check-total")) && price(await p.getByTestId("doc-check-total").textContent()) === sum && sum > 0);
    await sleep(900); say("correction: the last button is ready", await p.getByTestId("doc-issue").isEnabled());
  }
  await p.goto(`${SITE}admin/documents/?new=credit&customer=367`);
  say("credit: the customer is filled in", await seen(p.getByTestId("doc-who"), 40_000));
  await p.getByRole("button", { name: "+ חזרות" }).tap();
  await p.getByRole("textbox", { name: "מחיר: חזרות", exact: true }).fill("1");
  await p.getByTestId("doc-next").tap();
  say("credit: the check", await seen(p.getByTestId("doc-check-total")) && price(await p.getByTestId("doc-check-total").textContent()) === 1);
  // A day without Rivhit: what that day needs has to be here on an ordinary day.
  const one = fix ?? (await (async () => { await p.goto(`${SITE}admin/documents/`); await row.first().waitFor(); return row.first().evaluate((e) => e.getAttribute("data-testid").slice(4)); })());
  await p.goto(`${SITE}admin/print/?doc=${one}`);
  const inked = await seen(p.locator("article [data-row]").first(), 40_000), text = inked ? (await p.locator("article").innerText()).replace(/\s+/g, " ") : "";
  say("our own paper of an invoice", inked && /העתק/.test(text) && text.includes(one.slice(2)), `${await p.locator("article [data-row]").count()} lines`);
  await p.goto(`${SITE}admin/quotes/`);
  const quotes = p.locator('[data-testid^="q-card-"][href]');
  say("quotes: the list opens", await seen(quotes.first(), 40_000), `${await quotes.count()} quotes`);
  await quotes.first().tap();
  say("quotes: one opens, and not as a copy", await seen(p.locator('[data-testid^="q-line-"]').first(), 40_000) && await p.getByTestId("q-silent").count() === 0);
  await p.goto(`${SITE}admin/finished/`); say("finished: the list opens", await seen(p.getByRole("heading", { name: /נגמר/ }).first(), 40_000));
  await p.goto(`${SITE}admin/`); await sleep(6000); say("no notice that Rivhit is down", await p.getByTestId("rivhit-down").count() === 0);
  const mine = await ask(p, "product_edit_requests?select=id,retry_at,local_at&limit=1"); say("the managers can read which changes wait", mine === 200, String(mine));
  const kept = await ask(p, "rivhit_copies?select=doc_number&limit=1"); say("the copies are read only through the server", kept >= 400, String(kept));
  say("no sideways", await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 0);
  await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("kt-doc:")) localStorage.removeItem(k); });
  say("nothing was issued", pressed === 0);
} catch (e) { say("the manager's part broke", false, String(e).slice(0, 200)); }
const him = await open(PHONE);
try {
  await signIn(him.page, CUSTOMER);
  await him.page.goto(`${SITE}admin/documents/`); await him.page.waitForURL(/catalog/, { timeout: 20_000 }).catch(() => undefined);
  say("a customer is sent away", /catalog/.test(him.page.url()));
  const said = await him.page.evaluate(async (base) => {
    const key = Object.keys(localStorage).find((k) => /^sb-.*-auth-token$/.test(k)), token = JSON.parse(localStorage.getItem(key)).access_token;
    const host = `https://${/^sb-(.*)-auth-token$/.exec(key)[1]}.supabase.co`;
    const f = await fetch(`${host}/functions/v1/documents`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ action: "open", type: 1, number: 4581 }) });
    return f.status;
  });
  const sheet = await ask(him.page, "rpc/document_paper", { p_id: "00000000-0000-4000-8000-000000000000" }); say("a customer cannot read the paper of a document", sheet === 403, String(sheet));
  say("a customer cannot open a document at the server either", said === 403, String(said));
} catch (e) { say("the customer's part broke", false, String(e).slice(0, 200)); }
report.badCount = report.bad.length;
writeFileSync(`${out}signed.json`, JSON.stringify(report, null, 1));
await browser?.close();
