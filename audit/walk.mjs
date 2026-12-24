// Temporary, never merged. A stranger walks over the live site with a real Chrome:
// pictures of every public page, every link, every product page, every photo, errors
// and waiting times. Reads only; signs in nowhere and sends nothing.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const { chromium } = createRequire(new URL("../landing/package.json", import.meta.url))("@playwright/test");
const SITE = "https://orikenenb-lgtm.github.io/kerem-orders/";
const out = new URL("./out/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const report = { at: new Date().toISOString(), pages: [], links: [], sitemap: {}, photos: {}, visits: [] };
const get = async (u, method = "GET") => { for (let t = 0; t < 3; t++) try { return await fetch(u, { method, redirect: "follow", signal: AbortSignal.timeout(20_000) }); } catch (e) { if (t === 2) return { status: 0, ok: false, url: u, headers: new Headers(), text: async () => String(e) }; } };
async function pool(list, n, f) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) await f(list[i++]); })); }

report.build = await (await get(`${SITE}build-id.json?t=${Date.now()}`)).json().catch(() => null);
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome" });
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "he-IL", userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Mobile Safari/537.36" },
  small: { viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "he-IL" },
  computer: { viewport: { width: 1366, height: 768 }, locale: "he-IL" },
};
const list = await (await get(`${SITE}public-catalog.json`)).json().catch(() => ({}));
const products = list.rows ?? list.products ?? [];
const one = products[5]?.id;
const PAGES = ["", "view/", "prices/", "p/", "login/", "register/", "forgot/", "reset/", "accessibility/", "catalog/", "account/", "admin/", "collection/", "no-such-page/", ...(one ? [`product/?id=${one}`, `p/${one}/`] : [])];
const links = new Map();
for (const [device, options] of Object.entries(DEVICES)) {
  for (const path of PAGES) {
    const context = await browser.newContext(options), page = await context.newPage(), errors = [], bad = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 300)); });
    page.on("pageerror", (e) => errors.push(`page error: ${String(e).slice(0, 300)}`));
    page.on("requestfailed", (r) => bad.push(`${r.failure()?.errorText} ${r.url().slice(0, 160)}`));
    page.on("response", (r) => { if (r.status() >= 400) bad.push(`${r.status()} ${r.url().slice(0, 160)}`); });
    const t = Date.now();
    await page.goto(SITE + path, { waitUntil: "load", timeout: 45_000 }).catch((e) => errors.push(`goto: ${String(e).slice(0, 200)}`));
    await page.waitForTimeout(3500);
    const name = `${device}-${path.replace(/[/?=]+/g, "_").slice(0, 24) || "home"}`;
    await page.screenshot({ path: `${out}${name}-1.jpg`, type: "jpeg", quality: 70 }).catch(() => {});
    const facts = await page.evaluate(() => ({ url: location.href, title: document.title, h1: [...document.querySelectorAll("h1")].map((x) => x.innerText.slice(0, 80)), high: document.documentElement.scrollHeight, wide: document.documentElement.scrollWidth - innerWidth, noAlt: [...document.images].filter((i) => !i.hasAttribute("alt")).length, broken: [...document.images].filter((i) => i.complete && !i.naturalWidth).map((i) => i.src.slice(0, 120)), links: [...document.querySelectorAll("a[href]")].map((a) => [a.href, a.innerText.trim().slice(0, 40)]), buttonsWithoutName: [...document.querySelectorAll("button,a")].filter((b) => !b.innerText.trim() && !b.getAttribute("aria-label") && !b.title && !b.querySelector("img[alt]:not([alt=''])")).map((b) => b.outerHTML.slice(0, 140)), text: document.body.innerText.slice(0, 6000) })).catch((e) => ({ error: String(e) }));
    for (const [href, text] of facts.links ?? []) if (!links.has(href)) links.set(href, { text, from: path || "home" });
    delete facts.links;
    // Further down, a few screens.
    for (let s = 2; s <= 4 && (facts.high ?? 0) > options.viewport.height * (s - 1); s++) { await page.mouse.wheel(0, options.viewport.height * 0.9); await page.waitForTimeout(700); await page.screenshot({ path: `${out}${name}-${s}.jpg`, type: "jpeg", quality: 65 }).catch(() => {}); }
    if ((facts.high ?? 0) > options.viewport.height * 5) { await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(1200); await page.screenshot({ path: `${out}${name}-end.jpg`, type: "jpeg", quality: 65 }).catch(() => {}); }
    report.pages.push({ device, path, ms: Date.now() - t, errors: [...new Set(errors)], bad: [...new Set(bad)], ...facts });
    await context.close();
  }
}
// Every internal link, and every address of the site map.
await pool([...links].filter(([u]) => u.startsWith("http")), 8, async ([u, x]) => { const r = await get(u); report.links.push({ u, status: r.status, ...x }); });
const map = await (await get(`${SITE}sitemap.xml`)).text(), urls = [...map.matchAll(/<loc>([^<]+)/g)].map((m) => m[1].replace(/&amp;/g, "&"));
const wrong = []; await pool(urls, 12, async (u) => { const r = await get(u); if (r.status !== 200) wrong.push([r.status, u]); });
report.sitemap = { count: urls.length, wrong };
// How long a visitor waits, three times: first visit, second visit, category, search, product.
for (let n = 0; n < 3; n++) {
  const context = await browser.newContext(DEVICES.phone), v = {};
  const seen = async (page, f, ms = 20_000) => { const t = Date.now(); await page.waitForFunction(f, null, { timeout: ms, polling: 16 }).catch(() => {}); return Date.now() - t; };
  for (const visit of ["first", "second"]) {
    const page = await context.newPage(), t = Date.now();
    await page.goto(`${SITE}view/`, { waitUntil: "commit" });
    await seen(page, () => document.querySelectorAll(".kt-card h3").length > 5); v[`${visit}: products`] = Date.now() - t;
    await seen(page, () => { const i = [...document.images].filter((x) => { const b = x.getBoundingClientRect(); return b.top < innerHeight && b.bottom > 0 && b.width > 60; }); return i.length > 1 && i.every((x) => x.complete && x.naturalWidth); }); v[`${visit}: photos`] = Date.now() - t;
    await seen(page, () => window.ktRuns === true, 8000); v[`${visit}: answers`] = Date.now() - t;
    await page.waitForTimeout(4000);
    if (visit === "second") {
      const chip = page.getByRole("group", { name: "סינון לפי קטגוריה" }).getByRole("button").nth(3);
      if (await chip.count()) { const first = await page.locator(".kt-card h3").first().innerText(); const t2 = Date.now(); await chip.tap(); await page.waitForFunction((f) => document.querySelector(".kt-card h3")?.innerText !== f, first, { polling: 16, timeout: 9000 }).catch(() => {}); v.category = Date.now() - t2; }
      await page.screenshot({ path: `${out}visit-${n}-category.jpg`, type: "jpeg", quality: 65 });
    }
    await page.close();
  }
  report.visits.push(v); await context.close();
}
await browser.close();
writeFileSync(`${out}report.json`, JSON.stringify(report, null, 1));
console.log(JSON.stringify({ build: report.build, visits: report.visits, sitemap: report.sitemap, badLinks: report.links.filter((l) => l.status !== 200).slice(0, 20), errors: report.pages.filter((p) => p.errors.length || p.bad.length).map((p) => [p.device, p.path, p.errors, p.bad]) }, null, 1).slice(0, 9000));
