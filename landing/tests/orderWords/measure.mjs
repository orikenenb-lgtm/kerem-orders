// How well a set of utterances is understood: right, asked, or wrong without saying so. The last one is the one that counts.
import { PRODUCTS } from "./names.mjs";
const byCore = new Map(PRODUCTS.map((p) => [p.core, p])), byId = new Map(PRODUCTS.map((p) => [p.id, p]));

/** `understand` on one utterance against what he means. */
export function judge(got, meant) {
  const want = meant.split(";").map((s) => s.trim()).filter(Boolean).map((s) => {
    if (s[0] === "?") return { ask: s.slice(1) };
    const [core, n] = s.split("=");
    if (!byCore.has(core)) throw new Error(`the set names a product that is not in names.mjs: ${core}`);
    return { id: byCore.get(core).id, n: Number(n) };
  });
  const r = { right: 0, asked: 0, near: 0, rightly: 0, wrong: [] };
  const left = want.filter((w) => !w.ask), asks = want.length - left.length;
  let open = 0;
  for (const l of got.lines) {
    if (!l.sure) { open++; continue; }
    const k = left.findIndex((w) => w.id === l.options[0].id && w.n === l.quantity);
    if (k >= 0) { left.splice(k, 1); r.right++; } else r.wrong.push(`"${l.said}" became ${byId.get(l.options[0].id).core} = ${l.quantity}`);
  }
  // What he meant and is not certain has to stand there as a question, or at least among the words that were not understood.
  for (const w of left) if (got.lines.some((l) => !l.sure && l.options.slice(0, 8).some((o) => o.id === w.id))) r.near++;
  r.asked = left.length; r.rightly = asks;
  if (open + got.skipped.length < left.length + asks) r.wrong.push(`${left.length + asks - open - got.skipped.length} of what he said is nowhere`);
  return r;
}

export function measure(understand, index, set) {
  const sum = { lines: 0, right: 0, asked: 0, near: 0, rightly: 0, wrong: [], unsure: [] };
  for (const [text, meant] of set) {
    const r = judge(understand(text, index), meant);
    sum.lines += r.right + r.asked + r.rightly;
    for (const k of ["right", "asked", "near", "rightly"]) sum[k] += r[k];
    for (const w of r.wrong) sum.wrong.push(`${JSON.stringify(text)}: ${w}`);
    if (r.asked) sum.unsure.push(text);
  }
  return sum;
}
export const report = (name, s, n) => {
  const pct = (x) => `${((x / s.lines) * 100).toFixed(1)}%`, clear = s.right + s.asked;
  return `${name}: ${n} utterances, ${s.lines} lines. Right ${s.right} (${pct(s.right)}). Asked where he could not know ${s.rightly} (${pct(s.rightly)}). `
    + `Asked though a person would have known ${s.asked} (${pct(s.asked)}; the right product was among the answers in ${s.near}). WRONG WITHOUT SAYING SO ${s.wrong.length}. Of the ${clear} clear lines ${((s.right / clear) * 100).toFixed(1)}% came in by themselves.`;
};
