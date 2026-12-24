// Unit tests for lib/imageFallback.ts (+ the lib/images.ts URL builder it
// wraps) — run with `npm test` (plain node, no deps). Same on-the-fly TS
// transpile as tests/quantity.test.mjs; imageFallback imports images, which
// imports supabaseUrl, so all three go into one temp dir and the relative
// imports keep working.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "imgfb-"));
const transpile = (name) => {
  const src = readFileSync(join(here, "..", "lib", `${name}.ts`), "utf8");
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText.replace(/from "\.\/(\w+)"/g, 'from "./$1.mjs"');
  writeFileSync(join(tmp, `${name}.mjs`), js);
};
transpile("supabaseUrl");
transpile("images");
transpile("imageFallback");
const { rivhitImg, isSitePhoto, normRot } = await import(pathToFileURL(join(tmp, "images.mjs")).href);
const {
  ATTEMPT_PROXY, ATTEMPT_PROXY_RETRY, ATTEMPT_DIRECT, ATTEMPT_EXHAUSTED,
  isDirectFallbackAllowed, srcForAttempt, nextAttempt, stageOf, reduceError, directTurn,
} = await import(pathToFileURL(join(tmp, "imageFallback.mjs")).href);

const LINK = "https://api.rivhit.co.il/online/FileService.svc/getItemPic/512481045/photo.jpg";
const PROXY_PREFIX = "/functions/v1/rivhit-img?u=";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("✓", name); };

// ---- rivhitImg URL builder ----
t("proxy URL carries the encoded source, width and v=2 cache-buster", () => {
  const u = rivhitImg(LINK, 480, 0);
  assert.ok(u.includes(PROXY_PREFIX + encodeURIComponent(LINK)));
  assert.ok(u.includes("&w=480&v=2"));
  assert.ok(!u.includes("&rot="), "rot=0 must be omitted so the plain cached variant is reused");
});
t("empty picture link builds no URL at all", () => {
  assert.equal(rivhitImg(""), "");
});
t("rotation is normalized into 0-359 and joins the cache key", () => {
  assert.ok(rivhitImg(LINK, 480, 90).includes("&rot=90"));
  assert.ok(rivhitImg(LINK, 480, 450).includes("&rot=90"));
  assert.ok(rivhitImg(LINK, 480, -90).includes("&rot=270"));
  assert.ok(!rivhitImg(LINK, 480, 360).includes("&rot="));
  assert.ok(!rivhitImg(LINK, 480, NaN).includes("&rot="));
});

// ---- which URL each attempt loads ----
t("attempts 0 and 1 hit the proxy with the SAME URL (a pure retry)", () => {
  const a0 = srcForAttempt(LINK, ATTEMPT_PROXY, 480, 0);
  const a1 = srcForAttempt(LINK, ATTEMPT_PROXY_RETRY, 480, 0);
  assert.ok(a0.includes(PROXY_PREFIX));
  assert.equal(a0, a1);
});
t("attempt 2 falls back to the direct HTTPS source", () => {
  assert.equal(srcForAttempt(LINK, ATTEMPT_DIRECT, 480, 0), LINK);
});
t("direct fallback refuses non-HTTPS sources", () => {
  assert.equal(srcForAttempt("http://insecure/img.jpg", ATTEMPT_DIRECT), "");
  assert.equal(srcForAttempt("javascript:alert(1)", ATTEMPT_DIRECT), "");
  assert.equal(srcForAttempt("data:image/png;base64,xxxx", ATTEMPT_DIRECT), "");
});
t("empty / invalid URL renders the placeholder from the very first attempt", () => {
  assert.equal(srcForAttempt("", ATTEMPT_PROXY), "");
  assert.equal(srcForAttempt("", ATTEMPT_DIRECT), "");
  // Non-HTTPS junk never reaches the proxy either — zero network attempts.
  assert.equal(srcForAttempt("http://insecure/img.jpg", ATTEMPT_PROXY), "");
  assert.equal(srcForAttempt("not a url", ATTEMPT_PROXY), "");
});
t("invalid links report the no-url stage at every attempt", () => {
  assert.equal(stageOf(ATTEMPT_PROXY, "http://x/img.jpg"), "no-url");
  assert.equal(stageOf(ATTEMPT_PROXY, "not a url"), "no-url");
});
t("exhausted attempt renders the placeholder", () => {
  assert.equal(srcForAttempt(LINK, ATTEMPT_EXHAUSTED), "");
});

// ---- isDirectFallbackAllowed (tightened to the exact Rivhit host+path) ----
t("only a real HTTPS Rivhit getItemPic URL is eligible for the direct fallback", () => {
  assert.equal(isDirectFallbackAllowed(LINK), true);
  // case-insensitive host, standard port, trailing whitespace all fine
  assert.equal(isDirectFallbackAllowed("HTTPS://API.RIVHIT.CO.IL/online/FileService.svc/getItemPic/1/x"), true);
  assert.equal(isDirectFallbackAllowed("https://api.rivhit.co.il/ONLINE/FileService.svc/GetItemPic/1/x"), true); // case-insensitive path
  assert.equal(isDirectFallbackAllowed("  " + LINK + "  "), true);
  assert.equal(isDirectFallbackAllowed("https://api.rivhit.co.il:443/online/FileService.svc/getItemPic/1/x"), true);
});
t("the direct fallback rejects every non-Rivhit / non-HTTPS / spoofed source", () => {
  assert.equal(isDirectFallbackAllowed("http://api.rivhit.co.il/online/FileService.svc/getItemPic/1/x"), false); // not https
  assert.equal(isDirectFallbackAllowed("https://evil.example/online/FileService.svc/getItemPic/1/x"), false);   // wrong host
  assert.equal(isDirectFallbackAllowed("https://api.rivhit.co.il.evil.com/online/FileService.svc/getItemPic/1/x"), false); // suffix spoof
  assert.equal(isDirectFallbackAllowed("https://api.rivhit.co.il@evil.com/online/FileService.svc/getItemPic/1/x"), false); // userinfo trick
  assert.equal(isDirectFallbackAllowed("https://api.rivhit.co.il:8443/online/FileService.svc/getItemPic/1/x"), false); // odd port
  assert.equal(isDirectFallbackAllowed("https://api.rivhit.co.il/online/FileService.svc/getGroups/1"), false);   // wrong path
  assert.equal(isDirectFallbackAllowed("https://api.rivhit.co.il/online/FileService.svc/getItemPic/%2e%2e/x"), false); // encoded dot-segment
  assert.equal(isDirectFallbackAllowed("https://api.rivhit.co.il/online/FileService.svc/getItemPic/../secret"), false); // literal dot-segment
  assert.equal(isDirectFallbackAllowed("https://cdn.tracking.example/pixel.png"), false); // arbitrary tracking host
  assert.equal(isDirectFallbackAllowed("data:image/png;base64,xxxx"), false);
  assert.equal(isDirectFallbackAllowed("javascript:alert(1)"), false);
  assert.equal(isDirectFallbackAllowed("ftp://api.rivhit.co.il/online/FileService.svc/getItemPic/1/x"), false);
  assert.equal(isDirectFallbackAllowed(""), false);
  assert.equal(isDirectFallbackAllowed("not a url"), false);
});

// ---- the chain itself ----
t("proxy failure schedules ONE delayed retry (no immediate hammering)", () => {
  const next = nextAttempt(ATTEMPT_PROXY, LINK);
  assert.equal(next.attempt, ATTEMPT_PROXY_RETRY);
  assert.ok(next.delayMs >= 1000, "retry must wait for the worker to warm up");
});
t("after the retry, an HTTPS source falls back to direct", () => {
  const next = nextAttempt(ATTEMPT_PROXY_RETRY, LINK);
  assert.equal(next.attempt, ATTEMPT_DIRECT);
});
t("after the retry, a non-HTTPS source goes straight to the placeholder", () => {
  const next = nextAttempt(ATTEMPT_PROXY_RETRY, "http://x/img.jpg");
  assert.equal(next.attempt, ATTEMPT_EXHAUSTED);
});
t("after the direct attempt the chain ends at the placeholder", () => {
  const next = nextAttempt(ATTEMPT_DIRECT, LINK);
  assert.equal(next.attempt, ATTEMPT_EXHAUSTED);
});
t("the exhausted state never retries — no infinite loop", () => {
  assert.equal(nextAttempt(ATTEMPT_EXHAUSTED, LINK), null);
  assert.equal(nextAttempt(ATTEMPT_EXHAUSTED + 5, LINK), null);
});
t("a full walk of the chain makes at most 3 network attempts", () => {
  let attempt = ATTEMPT_PROXY;
  let requests = 0;
  for (let guard = 0; guard < 10; guard++) {
    const src = srcForAttempt(LINK, attempt, 480, 0);
    if (!src) break;           // placeholder — no request
    requests++;
    const next = nextAttempt(attempt, LINK);
    if (!next) break;
    attempt = next.attempt;
  }
  assert.equal(requests, 3, "proxy + retry + direct, nothing more");
});
t("a full walk with an empty or non-HTTPS link makes ZERO network attempts", () => {
  for (const link of ["", "http://x/img.jpg", "data:image/png;base64,x"]) {
    let attempt = ATTEMPT_PROXY;
    let requests = 0;
    for (let guard = 0; guard < 10; guard++) {
      const src = srcForAttempt(link, attempt, 480, 0);
      if (!src) break;
      requests++;
      const next = nextAttempt(attempt, link);
      if (!next) break;
      attempt = next.attempt;
    }
    assert.equal(requests, 0, `link "${link}" must never be requested`);
  }
});

// ---- stage names (manager-facing diagnostics) ----
t("stageOf reports the failure stage for the admin screens", () => {
  assert.equal(stageOf(ATTEMPT_PROXY, LINK), "proxy");
  assert.equal(stageOf(ATTEMPT_PROXY_RETRY, LINK), "proxy-retry");
  assert.equal(stageOf(ATTEMPT_DIRECT, LINK), "direct");
  assert.equal(stageOf(ATTEMPT_EXHAUSTED, LINK), "exhausted");
  assert.equal(stageOf(ATTEMPT_PROXY, ""), "no-url");
});

// ---- the component's onError decision, as pure data (reduceError) ----
t("proxy failure schedules the retry, nothing else", () => {
  assert.deepEqual(reduceError(ATTEMPT_PROXY, LINK), { type: "schedule", attempt: ATTEMPT_PROXY_RETRY, delayMs: 1200 });
});
t("retry failure on an HTTPS source schedules the direct hop", () => {
  assert.deepEqual(reduceError(ATTEMPT_PROXY_RETRY, LINK), { type: "schedule", attempt: ATTEMPT_DIRECT, delayMs: 300 });
});
t("direct failure is terminal and reports the exhausted stage", () => {
  const d = reduceError(ATTEMPT_DIRECT, LINK);
  assert.equal(d.type, "fail");
  assert.equal(stageOf(d.attempt, LINK), "exhausted");
});
t("a failure past the end never schedules a timer", () => {
  assert.equal(reduceError(ATTEMPT_EXHAUSTED, LINK).type, "fail");
  assert.equal(reduceError(ATTEMPT_EXHAUSTED + 3, LINK).type, "fail");
});
t("reduceError is idempotent — a double onError cannot double-schedule", () => {
  for (const a of [ATTEMPT_PROXY, ATTEMPT_PROXY_RETRY, ATTEMPT_DIRECT, ATTEMPT_EXHAUSTED]) {
    assert.deepEqual(reduceError(a, LINK), reduceError(a, LINK));
  }
});

// ---- ordered walks ----
t("an HTTPS walk visits proxy → proxy-retry → direct → exhausted with delays [1200, 300]", () => {
  const stages = [];
  const delays = [];
  let attempt = ATTEMPT_PROXY;
  for (let guard = 0; guard < 10; guard++) {
    stages.push(stageOf(attempt, LINK));
    const d = reduceError(attempt, LINK);
    if (d.type === "fail") { stages.push(stageOf(d.attempt, LINK)); break; }
    delays.push(d.delayMs);
    attempt = d.attempt;
  }
  assert.deepEqual(stages, ["proxy", "proxy-retry", "direct", "exhausted"]);
  assert.deepEqual(delays, [1200, 300]);
});
t("rotation rides every proxy attempt but the direct fallback ships the RAW link", () => {
  const p0 = srcForAttempt(LINK, ATTEMPT_PROXY, 480, 90);
  const p1 = srcForAttempt(LINK, ATTEMPT_PROXY_RETRY, 480, 90);
  assert.ok(p0.includes("&rot=90"));
  assert.equal(p0, p1);
  // Direct = the untouched original; rotation is re-applied in CSS instead.
  assert.equal(srcForAttempt(LINK, ATTEMPT_DIRECT, 480, 90), LINK);
});
t("the untouched original is turned to look like the proxy's picture, for every phone tag", () => {
  // Clockwise degrees the picture ends up turned, from the pixels as stored.
  const tag = { none: 0, "EXIF 3": 180, "EXIF 6": 90, "EXIF 8": 270 };
  const proxy = (exif, rot) => normRot(-(tag[exif] + rot)); // turns counter-clockwise, the tag too (deployed v11)
  const direct = (exif, rot) => normRot(tag[exif] + directTurn(rot)); // the browser obeys the tag, then the CSS
  // Upright phone photos carry a saved 180 (detect-orientation, 223 by hand).
  assert.equal(direct("EXIF 6", 180), proxy("EXIF 6", 180));
  assert.equal(direct("EXIF 8", 180), proxy("EXIF 8", 180));
  assert.equal(directTurn(180), 0, "today's rotate(180deg) showed these upside down");
  // The same, straightened by a few degrees on top.
  for (const tilt of [-7, 3, 12]) assert.equal(direct("EXIF 6", 180 + tilt), proxy("EXIF 6", 180 + tilt), `tilt ${tilt}`);
  // Photos without a tag, or with the harmless one.
  for (const exif of ["none", "EXIF 3"]) for (const rot of [0, 3, 90, 270, 357]) assert.equal(direct(exif, rot), proxy(exif, rot), `${exif}, saved ${rot}`);
  assert.equal(directTurn(null), 0);
});
t("w=0 requests the untouched original through the proxy (no w, no v)", () => {
  const src = srcForAttempt(LINK, ATTEMPT_PROXY, 0, 0);
  assert.ok(src.includes(PROXY_PREFIX));
  assert.ok(!src.includes("&w="));
  assert.ok(!src.includes("&v="));
});
t("out-of-range attempts clamp to the placeholder and the exhausted stage", () => {
  assert.equal(srcForAttempt(LINK, 99), "");
  assert.equal(stageOf(99, LINK), "exhausted");
});
t("reduceError terminates in exactly 3 decisions — the chain is finite", () => {
  // (onLoad halting the chain is a component behavior: onError is the only
  // caller of reduceError, so nothing can schedule past a successful load.
  // What IS provable here: the decision sequence itself always terminates.)
  let steps = 0;
  let attempt = ATTEMPT_PROXY;
  for (let guard = 0; guard < 10; guard++) {
    const d = reduceError(attempt, LINK);
    steps++;
    if (d.type === "fail") break;
    attempt = d.attempt;
  }
  assert.equal(steps, 3); // retry, direct, terminal — and no more
});

// ---- manager-uploaded photos (Supabase Storage, bucket product-photos) ----
const SITE = "https://mcdchalyzeqjkkgfeznd.supabase.co/storage/v1/object/public/product-photos/11111111-2222-4333-8444-555555555555/1795700000000.jpg";

t("site photo: recognised only on this project's host and the exact uuid/timestamp.jpg path", () => {
  assert.equal(isSitePhoto(SITE), true);
  for (const bad of [
    SITE.replace("https:", "http:"),
    SITE.replace("mcdchalyzeqjkkgfeznd", "evil"),
    SITE.replace("mcdchalyzeqjkkgfeznd.supabase.co", "mcdchalyzeqjkkgfeznd.supabase.co@evil.com"),
    SITE.replace(".supabase.co", ".supabase.co:8443"),
    SITE + "?x=1",
    SITE.replace("product-photos", "other-bucket"),
    SITE.replace("1795700000000.jpg", "../../x.jpg"),
    SITE.replace(".jpg", ".svg"),
    "https://api.rivhit.co.il/online/FileService.svc/getItemPic/riv/1.jpg",
    "", "javascript:alert(1)",
  ]) assert.equal(isSitePhoto(bad), false, bad);
});

t("site photo: served directly (never via the Rivhit proxy), tried twice, never 'direct' and never rotated", () => {
  assert.equal(rivhitImg(SITE, 480, 90), SITE);
  assert.equal(srcForAttempt(SITE, ATTEMPT_PROXY), SITE);
  assert.equal(srcForAttempt(SITE, ATTEMPT_PROXY_RETRY), SITE);
  assert.equal(srcForAttempt(SITE, ATTEMPT_DIRECT), "");
  assert.equal(stageOf(ATTEMPT_PROXY, SITE), "proxy");
  const a = reduceError(ATTEMPT_PROXY, SITE);
  assert.equal(a.type, "schedule"); assert.equal(a.attempt, ATTEMPT_PROXY_RETRY);
  const b = reduceError(ATTEMPT_PROXY_RETRY, SITE);
  assert.equal(b.type, "fail");
});

t("rivhit photos are unchanged by the site-photo branch", () => {
  const R = "https://api.rivhit.co.il/online/FileService.svc/getItemPic/riv000/item-pic/1.jpg";
  assert.match(rivhitImg(R), /functions\/v1\/rivhit-img\?u=/);
  assert.equal(srcForAttempt(R, ATTEMPT_DIRECT), R);
});

console.log(`\n${n} imageFallback tests passed`);
