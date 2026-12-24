"use client";

// Find a product to add: scanner, camera, or by name / code.
//
// Products hidden on the site are included: a quote may hold them too.

import { useEffect, useRef, useState } from "react";
import ProductImage from "../../../components/ProductImage";
import { ils, tokens } from "../../../../lib/ui";
import { codeMatchesProduct, normalizeCode } from "../../../../lib/inventory";
import { quoteErrorText, toCents, type ProductInfo, type Products, type QuoteError } from "../../../../lib/quotes";
import Scanner from "../../inventory/components/Scanner";
import WedgeInput, { scannerQuiet } from "../../inventory/components/WedgeInput";
import { searchProducts } from "./api";
import { useNoteScan } from "./noteScan";
import { ErrorBox, feedback, Pill } from "./StatusBits";
import { choiceBtn, field, labelStyle, muted, row, smallBtn, stack, toneBox } from "./styles";

/** The answer to a scan or a tap. The editor shows it next to its fixed bar: a scan is made from anywhere on the page. */
export type Said = { tone: "ok" | "warn" | "bad"; text: string };

export type ScanFn = (code: string) => void;

/** How long the scans of one code wait for the server, all together, when a product of the quote has it. */
const ASK_MS = 2_500;

/**
 * Scans are looked up one after the other, so a fast scanner loses none and
 * they are applied in order. The server is asked once about every code: some
 * codes stand on several products (four colours of one ball), and the quote
 * knows only its own. Without its answer a product we already know is used.
 */
export function useProductScan({ known, onPick, say, onSeveral, onLook }: {
  known: Products;
  onPick: (p: ProductInfo, by: "scan" | "tap") => void;
  say: (m: Said) => void;
  onSeveral: (code: string, rows: ProductInfo[]) => void;
  /** 1 = a scan came in, -1 = it was answered: until then nobody may leave with the quote. */
  onLook: (n: 1 | -1) => void;
}): ScanFn {
  const ref = useRef({ known, onPick, say, onSeveral, onLook });
  useEffect(() => { ref.current = { known, onPick, say, onSeveral, onLook }; });
  const chain = useRef<Promise<void>>(Promise.resolve());
  const asked = useRef(new Map<string, { answer: ReturnType<typeof searchProducts>; until: number }>());
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const ask = (code: string) => {
    const before = asked.current.get(code);
    if (before) return before;
    const a = { answer: searchProducts(code), until: performance.now() + ASK_MS };
    asked.current.set(code, a);
    void a.answer.then((r) => { if (!r.ok || !r.data.some((p) => codeMatchesProduct(code, p.sku, p.barcode))) asked.current.delete(code); });
    return a;
  };
  const [scan] = useState<ScanFn>(() => (raw: string) => {
    const bad = (text: string) => { feedback("bad"); ref.current.say({ tone: "bad", text }); };
    const n = normalizeCode(raw);
    // Asked now, and not when its turn comes: on a slow line the scans wait together, and not one after the other.
    const a = n.ok ? ask(n.code) : null;
    const one = async () => {
      if (!alive.current) return;
      if (!n.ok) { bad(n.error); return; }
      const is = (p: ProductInfo) => codeMatchesProduct(n.code, p.sku, p.barcode);
      const mine = Object.values(ref.current.known).filter(is);
      const { answer, until } = a!;
      const late = until - performance.now();
      const r = await (mine.length === 1 ? Promise.race([answer, new Promise<null>((ok) => setTimeout(() => ok(null), late))]) : answer);
      // The next code is just being scanned into a field of a line: until it is out again, that line holds half a number.
      if (document.activeElement?.closest(".kt-q-eline")) await scannerQuiet();
      if (!alive.current) return;
      if (r && !r.ok && mine.length !== 1) { bad(`${n.code} לא נוסף. ${quoteErrorText(r.err)}`); return; }
      const found = r?.ok ? r.data.filter(is) : [];
      const hits = [...found, ...mine.filter((m) => !found.some((p) => p.rivhit_id === m.rivhit_id))];
      if (!hits.length) { bad(`לא נמצא מוצר עם הקוד ${n.code}`); return; }
      if (hits.length > 1) { feedback("ok"); ref.current.say({ tone: "warn", text: "כמה מוצרים עם אותו קוד. בחרו אחד." }); ref.current.onSeveral(n.code, hits); return; }
      ref.current.onPick(hits[0], "scan");
    };
    ref.current.onLook(1);
    chain.current = chain.current.then(one).catch(() => undefined).then(() => ref.current.onLook(-1));
  });
  return scan;
}

export default function ProductPicker({ scan, missed, several, onClearSeveral, onPick, autoFocus = false }: {
  scan: ScanFn;
  /** A scan that cannot be used. */
  missed: () => void;
  /** One code, several products: the user chooses. `n` = so many times it was scanned until he did. */
  several: { code: string; rows: ProductInfo[]; n: number } | null;
  onClearSeveral: () => void;
  onPick: (p: ProductInfo, by: "scan" | "tap", n?: number) => void;
  autoFocus?: boolean;
}) {
  const [camera, setCamera] = useState(false);
  const [camErr, setCamErr] = useState("");
  const [q, setQ] = useState("");
  const [answer, setAnswer] = useState<{ q: string; rows: ProductInfo[]; err: QuoteError | null } | null>(null);
  const [tryNo, setTryNo] = useState(0);
  const term = q.trim();
  useEffect(() => {
    if (term.length < 2) return;
    let live = true;
    const t = setTimeout(() => {
      void searchProducts(term).then((r) => { if (live) setAnswer(r.ok ? { q: term, rows: r.data, err: null } : { q: term, rows: [], err: r.err }); });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [term, tryNo]);
  const now = term.length >= 2 && answer?.q === term ? answer : null;
  // Also while the camera is open: the scanner was quicker, and the camera goes. Unheard, its Enter would press "close the camera".
  const take = (code: string) => { setCamera(false); scan(code); };
  const searchScan = useNoteScan({ getValue: () => q, setValue: setQ, onScan: scan });

  return (
    <div style={stack("0.6rem")}>
      <div style={{ display: "flex", gap: "0.45rem", alignItems: "end" }}>
        <div className="kt-q-scan" style={{ flex: 1, minWidth: 0 }}><WedgeInput onScan={take} onMissed={() => { setCamera(false); missed(); }} /></div>
        <button type="button" onClick={() => { setCamErr(""); setCamera(true); }} aria-label="סריקה במצלמה" style={{ ...smallBtn, minHeight: 48, padding: "0.4rem 0.7rem", flex: "0 0 auto" }}>מצלמה</button>
      </div>
      {camErr && <p role="alert" style={{ ...toneBox("warn") }}>{camErr}</p>}

      {several && (
        <div style={stack("0.4rem")} data-testid="q-several" data-bad="">
          <strong style={{ fontFamily: tokens.rubik, color: tokens.text }}>לקוד {several.code} יש כמה מוצרים{several.n > 1 ? ` (נסרק ${several.n} פעמים)` : ""}:</strong>
          <Results rows={several.rows} onPick={(p) => { onClearSeveral(); onPick(p, "scan", several.n); }} />
          <button type="button" onClick={onClearSeveral} style={{ ...smallBtn, justifySelf: "start" }}>ביטול</button>
        </div>
      )}
      <label style={labelStyle}>חיפוש מוצר לפי שם או קוד
        <input data-testid="q-product-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" enterKeyHint="search" autoFocus={autoFocus}
          onKeyDown={(e) => {
            searchScan(e);
            // From a scanner too slow for that, or by hand: a code and Enter is a scan too.
            const v = e.currentTarget.value.trim();
            if (e.key === "Enter" && !e.defaultPrevented && /^\d{6,}$/.test(v)) { e.preventDefault(); setQ(""); scan(v); }
          }}
          placeholder="לפחות 2 אותיות" style={field} />
      </label>
      {term.length >= 2 && !now && <p role="status" style={muted}>מחפש…</p>}
      {now?.err && <ErrorBox text={quoteErrorText(now.err)} onRetry={() => { setAnswer(null); setTryNo((n) => n + 1); }} />}
      {now && !now.err && !now.rows.length && <p role="status" style={muted}>לא נמצא מוצר.</p>}
      {now && now.rows.length > 0 && (
        <>
          <Results rows={now.rows} onPick={(p) => { setQ(""); onPick(p, "tap"); }} />
          <button type="button" onClick={() => setQ("")} style={{ ...smallBtn, justifySelf: "start" }}>סגירת החיפוש</button>
        </>
      )}
      {camera && <Scanner onDetected={take} onClose={(e) => { setCamera(false); if (e) setCamErr(e); }} />}
    </div>
  );
}

function Results({ rows, onPick }: { rows: readonly ProductInfo[]; onPick: (p: ProductInfo) => void }) {
  return (
    <ul style={{ ...stack("0.4rem"), margin: 0, padding: 0 }}>
      {rows.map((p) => (
        <li key={p.rivhit_id} style={{ listStyle: "none", minWidth: 0 }}>
          <button type="button" data-testid={`q-product-${p.rivhit_id}`} onClick={() => onPick(p)} style={{ ...choiceBtn(false), width: "100%", minHeight: 64, display: "flex", gap: "0.6rem", alignItems: "center", textAlign: "start", padding: "0.4rem 0.6rem" }}>
            <span style={{ width: 48, height: 48, flex: "0 0 auto", borderRadius: 8, overflow: "hidden", display: "block" }}>
              <ProductImage pictureLink={p.picture_link} name={p.name} width={480} rotation={p.rotation_override}
                imgStyle={{ width: "100%", height: "100%", objectFit: "contain" }} placeholderStyle={{ width: "100%", height: "100%", fontSize: "0.6rem" }} />
            </span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ color: tokens.text, overflowWrap: "anywhere" }}>{p.name}</span>
              <span style={{ ...muted, display: "block", fontWeight: 400, fontSize: "0.84rem" }}><bdi dir="ltr">{p.sku || p.barcode || "ללא קוד"}</bdi></span>
              <span style={{ ...row, gap: "0.35rem" }}>
                <span style={{ ...muted, fontWeight: 700 }}>{p.price === null || toCents(p.price) <= 0 ? "אין מחיר" : ils(p.price)}</span>
                {!p.is_active && <Pill tone="warn">לא מוצג באתר</Pill>}
              </span>
            </span>
            <span aria-hidden="true" style={{ flex: "0 0 auto", color: tokens.accent }}>הוספה</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
