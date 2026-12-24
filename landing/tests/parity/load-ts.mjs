// Loads lib/<name>.ts(x) for a unit test: the real source, transpiled on the fly
// together with everything it imports, into a new temporary folder. A new folder
// means new modules, so loading twice is like opening the page twice.
//
//   const { runQuery } = await loadTs("catalogQuery");
//   const store = await loadTs("catalogStore", { "./supabaseClient": "export const supabase = globalThis.fake;" });
//
// `fakes`: the code to use instead of an import, by the name it is imported with.
// `head`: one line put on top of every module of lib/ (tests/parity/phone.mjs
// gives every browser tab a `window` of its own with it).
// `code`: the entry itself, when it is not a file of lib/.
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../../node_modules/typescript/lib/typescript.js";

const LIB = fileURLToPath(new URL("../../lib/", import.meta.url));
const compiled = new Map();

// Kept until the end of the run: a module may import another one later.
const ROOT = mkdtempSync(join(tmpdir(), "kt-lib-"));
process.on("exit", () => rmSync(ROOT, { recursive: true, force: true }));

function source(name) {
  if (!compiled.has(name)) {
    const file = [".ts", ".tsx"].map((x) => join(LIB, name + x)).find(existsSync);
    if (!file) throw new Error(`lib/${name} does not exist`);
    let code = readFileSync(file, "utf8");
    // Every flag counts as on here. Whoever switches one off in a hurry (docs/ROLLBACK.md) must not get a red check for it. A test of "off" says so itself.
    if (name === "featureFlags") code = code.replace(/^( {2}ff_\w+): false,/gm, "$1: true,");
    compiled.set(name, ts.transpileModule(code, {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText);
  }
  return compiled.get(name);
}

export async function loadTs(entry, fakes = {}, head = "", code = null) {
  const dir = mkdtempSync(join(ROOT, "page-"));
  const written = new Set();
  const imports = (text) => text.replace(/(\bfrom\s+|\bimport\s+|\bimport\s*\(\s*)"([^"]+)"/g, (all, before, what) => {
    if (what in fakes) {
      const file = `fake-${what.replace(/\W/g, "")}`;
      if (!written.has(file)) { written.add(file); writeFileSync(join(dir, `${file}.mjs`), imports(fakes[what])); }
      return `${before}"./${file}.mjs"`;
    }
    if (!what.startsWith("./")) return what.startsWith("node:") ? all : `${before}"${import.meta.resolve(what)}"`;
    write(what.slice(2));
    return `${before}"./${what.slice(2)}.mjs"`;
  });
  const write = (name) => {
    if (written.has(name)) return;
    written.add(name);
    writeFileSync(join(dir, `${name}.mjs`), `${head}\n${imports(name === entry && code !== null ? code : source(name))}`);
  };
  write(entry);
  return import(pathToFileURL(join(dir, `${entry}.mjs`)).href);
}
