// Local preview of the static export, emulating GitHub Pages.
//
// `next build` (output: export) emits the site under the /kerem-orders
// basePath, so a plain static server rooted at ./out serves index.html at "/"
// while its assets point at "/kerem-orders/..." and 404. This tiny server
// mounts ./out under that same basePath, mirroring production, and falls back
// to out/404.html (with a 404 status) for unknown paths — exactly like Pages.
//
//   npm run build && npm run serve   # http://localhost:8735/kerem-orders/
//
// The tests of the service worker need more of Pages than that, and pages that
// misbehave: startPages(site) with { dir, maxAge, htmlDelay, down }, which a test
// may change while the server runs (a deploy = another dir).
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, normalize, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const BASE = "/kerem-orders";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".mp4": "video/mp4",
  ".ico": "image/x-icon",
};
const ZIPPED = [".html", ".js", ".css", ".json", ".xml", ".svg", ".txt"];

async function tryFile(p) {
  try {
    const s = await stat(p);
    if (s.isFile()) return p;
    if (s.isDirectory()) {
      const idx = join(p, "index.html");
      const si = await stat(idx).catch(() => null);
      if (si?.isFile()) return idx;
    }
  } catch { /* not found */ }
  return null;
}

/**
 * site.dir        the exported folder
 * site.maxAge     seconds; Pages sends 600 for every file. Left out = no header, so a rebuild shows at once
 * site.htmlDelay  ms before a page is answered (a slow line)
 * site.down       true = the connection is cut (the site cannot be reached)
 * site.error      a status that every page is answered with (503: GitHub in trouble)
 * site.onRequest  called with every request before it is answered. It may change all of the above, and hold the
 *                 answer back by returning a promise
 * Resolves to { port, log, close }; log = one { path, status, sw } per request.
 */
export async function startPages(site, port = 0) {
  const log = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    let path = decodeURIComponent(url.pathname);
    const entry = { path: path + url.search, method: req.method, status: 0, navigation: /text\/html/.test(req.headers.accept ?? "") };
    log.push(entry);
    await site.onRequest?.(entry);
    if (site.down) { req.socket.destroy(); return; }
    if (entry.navigation && site.htmlDelay) await new Promise((ok) => setTimeout(ok, site.htmlDelay));
    const send = (status, headers, body) => { entry.status = status; res.writeHead(status, headers); res.end(req.method === "HEAD" ? undefined : body); };
    if (entry.navigation && site.error) { send(site.error, { "content-type": "text/html" }, `<h1>${site.error}</h1>`); return; }
    if (!path.startsWith(BASE + "/") && path !== BASE) {
      send(404, { "content-type": "text/plain" }, `Serve under ${BASE}/ — this mirrors the GitHub Pages basePath.`);
      return;
    }
    if (path === BASE) { send(301, { location: `${BASE}/${url.search}` }); return; }
    path = path.slice(BASE.length);
    const root = resolve(site.dir);
    const fsPath = normalize(join(root, path));
    if (!fsPath.startsWith(root)) { send(403, {}); return; }
    const found = await tryFile(fsPath);
    // A folder without its last slash: Pages sends the browser to the right address.
    if (found?.endsWith("index.html") && !path.endsWith("/") && !path.endsWith("index.html")) { send(301, { location: `${BASE}${path}/${url.search}` }); return; }
    const file = found ?? (extname(fsPath) ? null : await tryFile(fsPath + ".html"));
    const ext = file ? extname(file) : ".html";
    const raw = await readFile(file ?? join(root, "404.html")).catch(() => Buffer.from("404"));
    const etag = `"${createHash("md5").update(raw).digest("hex")}"`;
    const headers = { "content-type": MIME[ext] ?? "application/octet-stream", etag, vary: "Accept-Encoding", ...(site.maxAge === undefined ? {} : { "cache-control": `max-age=${site.maxAge}` }) };
    if (file && req.headers["if-none-match"] === etag) { send(304, headers); return; }
    const zip = ZIPPED.includes(ext) && /gzip/.test(req.headers["accept-encoding"] ?? "");
    send(file ? 200 : 404, zip ? { ...headers, "content-encoding": "gzip" } : headers, zip ? gzipSync(raw, { level: 1 }) : raw);
  });
  server.keepAliveTimeout = 120_000;
  await new Promise((ok) => server.listen(port, ok));
  return { port: server.address().port, log, close: () => { server.closeAllConnections(); server.close(); } };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = normalize(process.argv[2] || "out");
  const { port } = await startPages({ dir }, Number(process.env.PORT) || 8735);
  console.log(`serving ${dir} at http://localhost:${port}${BASE}/`);
}
