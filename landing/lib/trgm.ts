// word_similarity() of Postgres' pg_trgm, bit for bit: the same three-letter
// pieces, the same hashing and the same float4 rounding. So a search on the
// phone finds the same products as the search in the database.
//
// tests/parity/ compares it with a real Postgres. Run it after any change here:
// one different bit moves products around in the results.

const encoder = new TextEncoder();
const CRC = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  CRC[n] = c >>> 0;
}

/** Three letters → the 3 bytes Postgres keeps of them. Three plain bytes stay
 *  themselves; anything longer (every Hebrew letter is 2 bytes) is hashed with
 *  its old CRC32, which shifts the wrong way. That mistake is part of the format. */
function key(three: string): number {
  const b = encoder.encode(three);
  if (b.length === 3) return b[0] | (b[1] << 8) | (b[2] << 16);
  let crc = 0xffffffff;
  for (const x of b) crc = (CRC[((crc >>> 24) ^ x) & 0xff] ^ (crc << 8)) >>> 0;
  return (crc ^ 0xffffffff) & 0xffffff;
}

/** What Postgres counts as part of a word: iswalpha() || iswdigit(). */
const WORD = /[\p{Alphabetic}\p{Nd}]+/gu;
/** It lowers letter by letter; String.toLowerCase() looks at the whole word. */
const low = (c: string) => (c === "\u0130" ? "i" : c.toLowerCase());

/** The three-letter pieces of a text, in order, repetitions included. */
export function trigrams(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(WORD)) {
    const w = [" ", " ", ...[...m[0]].map(low), " "];
    for (let i = 0; i + 2 < w.length; i++) out.push(key(w[i] + w[i + 1] + w[i + 2]));
  }
  return out;
}

const f4 = Math.fround;

/** word_similarity(query, text), 0..1: how well the query matches the best
 *  run of words in the text. */
export function wordSimilarity(query: readonly number[], text: readonly number[]): number {
  const q = new Set(query);
  const qSize = q.size;
  const share = (hits: number, size: number) => f4(f4(hits) / f4(qSize + size - hits));
  const lastAt = new Map<number, number>();
  let size = 0, hits = 0, lower = -1, best = 0;
  for (let i = 0; i < text.length; i++) {
    const t = text[i];
    const hit = q.has(t);
    if (lower >= 0 || hit) {
      if (!lastAt.has(t)) { size++; if (hit) hits++; }
      lastAt.set(t, i);
    }
    if (!hit) continue;
    if (lower === -1) { lower = i; size = 1; }
    // The window ends here; move its start as long as that makes it better.
    let now = share(hits, size), h = hits, s = size;
    const from = lower;
    for (let k = lower; k <= i; k++) {
      const x = share(h, s);
      if (x > now) { now = x; size = s; lower = k; hits = h; }
      const p = text[k];
      if (lastAt.get(p) === k) { s--; if (q.has(p)) h--; }
    }
    if (now > best) best = now;
    for (let k = from; k < lower; k++) if (lastAt.get(text[k]) === k) lastAt.delete(text[k]);
  }
  return best;
}
