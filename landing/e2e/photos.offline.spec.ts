import { chromium, expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import sharp from "sharp";
import ts from "typescript";
import { mockSupabase, newShop, PRODUCTS, seedSession } from "./mockSupabase";

// Product photos in a real browser.
//
// Part 1 shows ONE ProductImage on an empty page: the real component and its
// libraries, transpiled here and run with React's own files, against a local
// server that is slow or broken on purpose. It needs no build of the site, and
// it knows which static copies exist, which a normal test build does not (its
// list of copies is empty).
//
// Part 2 are the real pages of the build. The tests about static copies need a
// build that has some, and are skipped without: put photos into a copy of
// landing/ and build it (scripts/speedLab.mjs --prepare <copy> does the first
// and prints the second), then run this file from there with E2E_REUSE_BUILD=1.

const LANDING = join(__dirname, "..");
const read = (file: string) => readFileSync(join(LANDING, file), "utf8");
const RIVHIT = "https://api.rivhit.co.il/online/FileService.svc/getItemPic/512481045/";
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

// ---------------------------------------------------------------- pictures --

/** A toy with a red head above and a blue foot at the bottom left: every wrong turn shows. */
const toy = (hue: number, width: number) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${(width * 4) / 3}" viewBox="0 0 120 160"><rect width="120" height="160" fill="#f4f2f0"/><rect x="30" y="25" width="60" height="100" rx="9" fill="hsl(${hue} 80% 45%)"/><circle cx="60" cy="26" r="17" fill="#e11"/><rect x="12" y="130" width="42" height="20" fill="#12c"/></svg>`)).removeAlpha();
/** The original as an upright phone stores it: on its side, with a tag. */
const phoneOriginal = async () => sharp(await toy(120, 900).png().toBuffer()).rotate(270).withMetadata({ orientation: 6 }).jpeg().toBuffer();
/** What is where the head and the foot belong in a picture of the frame. */
async function headAndFoot(frame: Buffer) {
  const { data, info } = await sharp(frame).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => { const i = (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * 3; const [r, g, b] = data.subarray(i, i + 3); return r > 170 && g < 90 ? "red" : b > 140 && r < 100 ? "blue" : "other"; };
  // The photo is 3:4, centred in a square frame with a 16 px border (320 px).
  return [at(0.5, 0.05 + 0.9 * 0.16), at(0.5 - 0.675 / 2 + 0.675 * 0.27, 0.05 + 0.9 * 0.87)];
}

// ------------------------------------------------------- one photo on a page --

const REACT = { react: "react/cjs/react.production.js", "react/jsx-runtime": "react/cjs/react-jsx-runtime.production.js", "react-dom": "react-dom/cjs/react-dom.production.js", "react-dom/client": "react-dom/cjs/react-dom-client.production.js", scheduler: "scheduler/cjs/scheduler.production.js" };
const OURS = ["app/components/ProductImage.tsx", "lib/ui.ts", "lib/featureFlags.ts", "lib/imageFallback.ts", "lib/imageMirror.ts", "lib/images.ts", "lib/supabaseUrl.ts"];
/** Module name → its code as CommonJS. `copies`: the list the deploy would have written. */
function modules(copies: string, flag = true): Record<string, string> {
  const ours = OURS.map((file) => {
    const code = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    return [file.replace(/^.*\/|\.tsx?$/g, ""), flag ? code : code.replace("ff_fast_photos: true", "ff_fast_photos: false")];
  });
  return { ...Object.fromEntries(ours), "imageMirror.data": `exports.MIRRORED_480 = ${JSON.stringify(copies)};` };
}

type Show = { link: string | null; width?: number; rotation?: number | null; auto?: boolean; status?: boolean; retryKey?: number };
declare global { interface Window { show: (s: Show | null) => void; warm: (link: string, rot: number | null) => void; film: string[]; said: string[]; shift: number } }

/** Runs in the page: loads the modules, draws <ProductImage> in a frame like the product page's, and films it. */
function stage([sources, api]: [Record<string, string>, string]) {
  const made: Record<string, { exports: Record<string, unknown> }> = {};
  const process = { env: { NEXT_PUBLIC_SUPABASE_URL: api, NEXT_PUBLIC_BASE_PATH: "" } };
  const load = (name: string): Record<string, unknown> => {
    const key = sources[name] ? name : name.split("/").pop()!;
    if (!made[key]) { made[key] = { exports: {} }; new Function("require", "module", "exports", "process", sources[key])(load, made[key], made[key].exports, process); }
    return made[key].exports;
  };
  const { createElement } = load("react") as unknown as typeof import("react");
  const root = (load("react-dom/client") as unknown as typeof import("react-dom/client")).createRoot(document.getElementById("root")!);
  const ProductImage = load("ProductImage").default as React.ComponentType<Record<string, unknown>>;
  window.warm = load("imageMirror").warmBigPhoto as Window["warm"];
  window.said = []; window.film = []; window.shift = 0;
  window.show = (s) => {
    window.film.length = 0;
    root.render(s && createElement("div", { id: "frame" }, createElement(ProductImage, {
      pictureLink: s.link, name: "בובה", width: s.width, rotation: s.rotation, retryKey: s.retryKey,
      imgStyle: s.auto ? { maxWidth: "100%", maxHeight: "100%", width: "auto", height: "auto" } : undefined,
      onStatus: s.status ? (x: { phase: string; stage: string }) => window.said.push(`${x.phase} ${x.stage}`) : undefined,
    })));
  };
  new PerformanceObserver((l) => l.getEntries().forEach((e) => { window.shift += (e as unknown as { value: number }).value; })).observe({ type: "layout-shift", buffered: true });
  const look = () => {
    const img = document.querySelector<HTMLImageElement>("#frame img"), url = img?.currentSrc ?? "";
    const what = url.includes("/pimg/") ? url.split("/").slice(-2).join("/") : url.includes("rivhit-img") ? "proxy" : url ? "original" : "nothing";
    const state = img ? (img.complete && img.naturalWidth ? what : "empty") : document.querySelector("#frame") ? "placeholder" : "";
    if (state && window.film.at(-1) !== state) window.film.push(state);
    requestAnimationFrame(look);
  };
  look();
}

type Rule = { has: string; ms?: number; status?: number };
type Bench = { page: Page; context: BrowserContext; asked: string[]; rules: Rule[]; show: (s: Show | null) => Promise<void>; film: () => Promise<string[]>; until: (state: string) => Promise<void>; frame: () => Promise<Buffer>; errors: string[] };

/** Nothing of this file leaves the machine: a page preconnects to the live project otherwise. */
let browser: Browser;
test.beforeAll(async () => { browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium", args: ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] }); });
test.afterAll(() => browser.close());

async function bench(copies: string, run: (b: Bench) => Promise<void>, { rules = [] as Rule[], flag = true } = {}) {
  const asked: string[] = [], errors: string[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x"), link = url.searchParams.get("u") ?? "", w = Number(url.searchParams.get("w"));
    if (url.pathname === "/") { res.writeHead(200, { "content-type": "text/html" }); return res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>#frame{width:320px;box-sizing:border-box;aspect-ratio:1;padding:16px;display:flex;align-items:center;justify-content:center;overflow:hidden;background:#fff}#frame img{mix-blend-mode:multiply}</style><div id="root"></div>'); }
    if (url.pathname === "/favicon.ico") { res.writeHead(204); return res.end(); }
    const what = link ? `proxy ${link.replace(RIVHIT, "")} ${w}${url.searchParams.has("rot") ? ` rot ${url.searchParams.get("rot")}` : ""}` : url.pathname.replace("/pimg/", "").replace("512481045_", "");
    asked.push(what);
    const rule = bench.rules.find((r) => what.includes(r.has));
    if (rule?.ms) await new Promise((ok) => setTimeout(ok, rule.ms));
    if (rule?.status) { res.writeHead(rule.status); return res.end(); }
    const picture = toy(what.includes("other") ? 60 : 200, w || Number(/^\d+/.exec(what)?.[0]));
    res.writeHead(200, { "content-type": link ? "image/jpeg" : "image/webp", "cache-control": "max-age=600" });
    res.end(await (link ? picture.jpeg() : picture.webp()).toBuffer());
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const context = await browser.newContext(PHONE), page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  const bench: Bench = {
    page, context, asked, rules, errors,
    show: (s) => page.evaluate((x) => window.show(x), s),
    film: () => page.evaluate(() => [...window.film]),
    until: async (state) => { await expect.poll(() => page.evaluate(() => window.film.at(-1)), { timeout: 8000 }).toBe(state); },
    frame: () => page.locator("#frame").screenshot(),
  };
  try {
    await page.goto(`${api}/`);
    await page.evaluate(stage, [{ ...Object.fromEntries(Object.entries(REACT).map(([k, f]) => [k, read(`node_modules/${f}`)])), ...modules(copies, flag) }, api] as [Record<string, string>, string]);
    await run(bench);
    expect(errors, errors.join("\n")).toEqual([]);
  } finally {
    await context.close();
    server.close();
    server.closeAllConnections();
  }
}
const A = `${RIVHIT}a`, OTHER = `${RIVHIT}other`;
const COPIES = "512481045_a,512481045_a_r180,512481045_other,512481045_half-,512481045_old*";

test.describe("one photo", () => {
  test("a card loads its static copy, and nothing else", async () => {
    await bench(COPIES, async (b) => {
      await b.show({ link: A }); await b.until("480/512481045_a.webp");
      expect(b.asked).toEqual(["480/a.webp"]);
      expect(await b.page.locator("#frame img").evaluate((i: HTMLImageElement) => [i.loading, i.alt])).toEqual(["lazy", "בובה"]);
    });
  });

  test("the big photo: the small copy at once, then the sharp one in its place", async () => {
    await bench(COPIES, async (b) => {
      for (const auto of [true, false]) {
        // The photo before goes first: it can stand for one more frame, and would be the beginning of this film.
        await b.show(null);
        await expect(b.page.locator("#frame")).toHaveCount(0);
        b.asked.length = 0;
        await b.show({ link: A, width: 900, auto, rotation: auto ? 180 : null });
        const key = auto ? "512481045_a_r180" : "512481045_a";
        await b.until(`480/${key}.webp`);
        const early = await b.frame(), shift = await b.page.evaluate(() => { document.querySelector("#frame img")!.id = "same"; return window.shift; });
        await b.until(`960/${key}.webp`);
        const late = await b.frame();
        expect((await b.film()).filter((s) => s !== "empty"), "nothing between the small and the big one").toEqual([`480/${key}.webp`, `960/${key}.webp`]);
        expect((await b.film()).lastIndexOf("empty"), "empty at most before the first picture").toBeLessThanOrEqual(0);
        expect(await b.page.locator("#frame img#same").count(), "the same element").toBe(1);
        expect(await b.page.evaluate(() => window.shift)).toBe(shift);
        // Head and foot are in the same places: nothing jumped, nothing turned.
        expect([await headAndFoot(early), await headAndFoot(late)]).toEqual([["red", "blue"], ["red", "blue"]]);
        expect(b.asked.filter((a) => a.startsWith("proxy"))).toEqual([]);
      }
    }, { rules: [{ has: "960/", ms: 400 }] });
  });

  test("the big copy fails: the proxy, with the small copy on the screen until then", async () => {
    await bench(COPIES, async (b) => {
      await b.show({ link: A, width: 900, rotation: 180 }); await b.until("proxy");
      expect((await b.film()).filter((s) => s !== "empty")).toEqual(["480/512481045_a_r180.webp", "proxy"]);
      expect(b.asked).toEqual(["480/a_r180.webp", "960/a_r180.webp", "proxy a 900 rot 180"]);
    }, { rules: [{ has: "960/", status: 404 }, { has: "proxy", ms: 400 }] });
  });

  test("the proxy fails as well: the small copy stays, no placeholder and no 3 MB original", async () => {
    await bench(COPIES, async (b) => {
      const originals: string[] = []; b.page.on("request", (r) => { if (r.url().startsWith(RIVHIT)) originals.push(r.url()); });
      await b.show({ link: `${RIVHIT}half`, width: 900 }); await b.page.waitForTimeout(2500);
      expect((await b.film()).at(-1)).toBe("480/512481045_half.webp");
      expect(b.asked, "a photo with only a small copy does not ask for a big file").toEqual(["480/half.webp", "proxy half 900", "proxy half 900"]);
      expect(originals).toEqual([]);
    }, { rules: [{ has: "proxy", status: 546 }] });
  });

  test("the small copy fails: the big one directly", async () => {
    await bench(COPIES, async (b) => {
      await b.show({ link: A, width: 900 }); await b.until("960/512481045_a.webp");
      expect(b.asked.sort()).toEqual(["480/a.webp", "960/a.webp"]);
    }, { rules: [{ has: "480/", status: 404 }] });
  });

  test("no static file and no proxy: the untouched original, the right way up; without it the placeholder", async () => {
    await bench(COPIES, async (b) => {
      const original = await phoneOriginal();
      let alive = true, originals = 0;
      await b.context.route(`${RIVHIT}**`, (r) => { originals++; return alive ? r.fulfill({ contentType: "image/jpeg", body: original }) : r.fulfill({ status: 404 }); });
      // Every upright phone photo carries a saved 180 (it makes up for the proxy's wrong turn).
      await b.show({ link: A, width: 900, rotation: 180 }); await b.until("original");
      expect(await headAndFoot(await b.frame())).toEqual(["red", "blue"]);
      expect(b.asked.filter((a) => a.startsWith("proxy")).length).toBe(2);
      for (const width of [480, 900]) {
        alive = false; originals = 0; b.asked.length = 0;
        await b.show({ link: OTHER, width }); await b.until("placeholder");
        await expect(b.page.getByRole("img", { name: "תמונת המוצר אינה זמינה" })).toBeVisible();
        expect([b.asked.filter((a) => a.startsWith("proxy")).length, originals], "2 + 1 tries, then quiet").toEqual([2, 1]);
      }
    }, { rules: [{ has: "0/", status: 404 }, { has: "proxy", status: 546 }] });
  });

  test("no link, or a link that is not ours: the placeholder without one request", async () => {
    await bench(COPIES, async (b) => {
      for (const link of [null, "", "http://api.rivhit.co.il/x", "https://evil.example/x.jpg"]) for (const width of [480, 900]) { await b.show({ link, width }); await b.until("placeholder"); }
      expect(b.asked).toEqual([]);
    });
  });

  test("a photo that is not in this build: the proxy, as always", async () => {
    await bench("", async (b) => {
      await b.show({ link: A, rotation: 180 }); await b.until("proxy");
      await b.show({ link: OTHER, width: 960 }); await expect.poll(() => b.asked).toEqual(["proxy a 480 rot 180", "proxy other 960"]);
    });
    // In this build, but made without an encoder: JPEG, and no big one.
    await bench(COPIES, async (b) => {
      await b.show({ link: `${RIVHIT}old` }); await b.until("480/512481045_old.jpg");
      expect(b.asked).toEqual(["480/old.jpg"]);
    });
  });

  test("another product before the first photo is sharp: nothing of the first one comes later", async () => {
    await bench(COPIES, async (b) => {
      await b.show({ link: A, width: 900 }); await b.until("480/512481045_a.webp");
      await b.show({ link: OTHER, width: 900 }); await b.until("960/512481045_other.webp");
      await b.page.waitForTimeout(900);
      expect((await b.film()).filter((s) => /_a\.webp/.test(s) && s.startsWith("960"))).toEqual([]);
      expect((await b.film()).at(-1)).toBe("960/512481045_other.webp");
      await b.show(null); b.asked.length = 0; await b.page.waitForTimeout(300);
      expect(b.asked).toEqual([]);
    }, { rules: [{ has: "960/a", ms: 700 }] });
  });

  test("finger down on the card: the big photo is there when the product opens", async () => {
    await bench(COPIES, async (b) => {
      await b.show({ link: A }); await b.until("480/512481045_a.webp");
      await b.page.evaluate((l) => { window.warm(l, null); window.warm(l, 90); }, A); await b.page.waitForTimeout(700);
      expect(b.asked, "only the copy that exists, never the proxy").toEqual(["480/a.webp", "960/a.webp"]);
      await b.show({ link: A, width: 900 }); await b.until("960/512481045_a.webp");
      expect(b.asked.length, "nothing is fetched twice").toBe(2);
    }, { rules: [{ has: "960/", ms: 400 }] });
  });

  test("the manager's photo screens: always the live photo, every stage reported", async () => {
    await bench(COPIES, async (b) => {
      const said = () => b.page.evaluate(() => window.said.splice(0).join(", "));
      await b.context.route(`${RIVHIT}**`, (r) => r.fulfill({ status: 404 }));
      await b.show({ link: A, status: true }); await b.until("proxy");
      expect(b.asked).toEqual(["proxy a 480"]);
      await expect.poll(said).toBe("loading proxy, loaded proxy");
      b.rules.push({ has: "proxy", status: 546 });
      await b.show({ link: OTHER, status: true }); await b.until("placeholder");
      expect(await said()).toBe("loading proxy, loading proxy-retry, loading direct, failed exhausted");
      b.rules.length = 0;
      await b.show({ link: OTHER, status: true, retryKey: 1 }); await b.until("proxy");
      await expect.poll(said).toBe("loading proxy, loaded proxy");
    });
  });

  test("ff_fast_photos off: small JPEG copies, big photos from the proxy, nothing in advance", async () => {
    await bench("512481045_a*", async (b) => {
      await b.show({ link: A }); await b.until("480/512481045_a.jpg");
      await b.page.evaluate((l) => window.warm(l, null), A);
      await b.show({ link: A, width: 900 }); await b.until("proxy");
      expect((await b.film()).filter((s) => s !== "empty")).toEqual(["proxy"]);
      expect(b.asked).toEqual(["480/a.jpg", "proxy a 900"]);
    }, { flag: false });
  });

  test("an exported page starts both photos before its code arrives", () => {
    const sources = modules(COPIES), made: Record<string, { exports: Record<string, unknown> }> = {}, real = createRequire(join(LANDING, "package.json"));
    const load = (name: string): Record<string, unknown> => {
      const key = name.split("/").pop()!;
      if (!sources[key]) return real(name);
      if (!made[key]) { made[key] = { exports: {} }; new Function("require", "module", "exports", "process", sources[key])(load, made[key], made[key].exports, { env: { NEXT_PUBLIC_BASE_PATH: "/kerem-orders" } }); }
      return made[key].exports;
    };
    const { createElement: h } = real("react") as typeof import("react");
    const { renderToString } = real("react-dom/server") as typeof import("react-dom/server");
    const html = (width: number, rotation: number | null) => renderToString(h("html", null, h("head"), h("body", null, h(load("ProductImage").default as React.ComponentType<Record<string, unknown>>, { pictureLink: A, name: "בובה", width, rotation }))));
    const preloads = (s: string) => [...s.matchAll(/<link rel="preload"[^>]*href="([^"]+)"/g)].map((m) => m[1]).sort();
    const big = html(900, 180);
    expect(preloads(big)).toEqual(["/kerem-orders/pimg/480/512481045_a_r180.webp", "/kerem-orders/pimg/960/512481045_a_r180.webp"]);
    expect(big).toMatch(/<img src="\/kerem-orders\/pimg\/480\/512481045_a_r180\.webp" alt="בובה" loading="eager"/);
    expect(preloads(html(480, null)), "card photos stay lazy").toEqual([]);
    expect(preloads(html(900, 90)), "no copy: as before").not.toContain("/kerem-orders/pimg/960/512481045_a_r90.webp");
  });
});

// --------------------------------------------------------- the pages of the build --

const OUT = join(LANDING, "out");
/** Photos that are in this build in both sizes, as products. */
const copied = (existsSync(join(OUT, "pimg", "960")) ? readdirSync(join(OUT, "pimg", "960")) : []).filter((f) => !f.startsWith("site_")).slice(0, 8).map((f, i) => {
  const [, account, picture, , rot] = /^(\d+)_([A-Za-z0-9]+)(_r(\d+))?\.webp$/.exec(f)!;
  return { ...PRODUCTS[i], id: `photo-${i}`, name: `מוצר עם תמונה ${i}`, picture_link: `https://api.rivhit.co.il/online/FileService.svc/getItemPic/${account}/${picture}`, rotation_override: rot ? Number(rot) : null };
});

async function shopPage(context: BrowserContext, products: unknown[]) {
  const asked: string[] = [];
  await mockSupabase(context, { rocket: true, shop: newShop({ products: products as typeof PRODUCTS }) });
  await context.route(/\/functions\/v1\/rivhit-img/, async (r) => { asked.push(`proxy ${new URL(r.request().url()).searchParams.get("w")}`); await r.fulfill({ contentType: "image/jpeg", body: await toy(20, 480).jpeg().toBuffer() }); });
  // One product by its id, as the pages from before the local catalogue ask for it.
  await context.route(/\/rest\/v1\/products\?.*\bid=eq\./, (r) => {
    const one = products.find((p) => r.request().url().includes(`id=eq.${(p as { id: string }).id}`));
    return r.fulfill({ json: r.request().headers().accept?.includes("pgrst.object") ? one : one ? [one] : [] });
  });
  context.on("request", (r) => { const m = /\/pimg\/(.+)$/.exec(r.url()); if (m) asked.push(m[1]); });
  return { page: await context.newPage(), asked };
}

test.describe("the pages", () => {
  test("photos without a copy come from the proxy, and a product without a photo says so", async ({ baseURL }) => {
    const context = await browser.newContext({ ...PHONE, baseURL, locale: "he-IL" });
    const { page, asked } = await shopPage(context, [{ ...PRODUCTS[0], picture_link: `${RIVHIT}nocopy1` }, { ...PRODUCTS[1], picture_link: `${RIVHIT}nocopy2`, rotation_override: 180 }, { ...PRODUCTS[2], picture_link: "" }]);
    await page.goto("view/");
    await expect(page.locator(".kt-card img")).toHaveCount(2);
    await expect(page.locator(".kt-card").getByRole("img", { name: "תמונת המוצר אינה זמינה" })).toHaveCount(1);
    await expect.poll(() => page.locator(".kt-card img").evaluateAll((all) => (all as HTMLImageElement[]).every((i) => i.complete && i.naturalWidth > 0))).toBe(true);
    expect(asked.filter((a) => a.startsWith("proxy"))).toEqual(["proxy 480", "proxy 480"]);
    await context.close();
  });

  test("with copies: no page asks the proxy, and a product opens with its photo", async ({ baseURL }) => {
    test.skip(!copied.length, "this build has no static photos (see the top of this file)");
    const context = await browser.newContext({ ...PHONE, baseURL, locale: "he-IL" });
    const { page, asked } = await shopPage(context, copied);
    await seedSession(context);
    const drawn = (sel: string, width: number) => expect.poll(() => page.locator(sel).evaluateAll((all, w) => all.length > 0 && (all as HTMLImageElement[]).every((i) => i.complete && i.naturalWidth >= w), width), { timeout: 15_000 }).toBe(true);
    await page.goto("view/");
    await expect(page.locator(".kt-card").first()).toBeVisible();
    await drawn(".kt-card >> nth=0 >> img", 100);
    await page.goto(`product/?id=${copied[0].id}`);
    await expect(page.getByRole("heading", { name: copied[0].name })).toBeVisible();
    await expect(page.locator("main img").first()).toHaveAttribute("src", /\/pimg\/960\//, { timeout: 15_000 });
    expect(asked.filter((a) => a.startsWith("proxy"))).toEqual([]);
    expect(asked.some((a) => a.startsWith("960/"))).toBe(true);
    await context.close();
  });
});
