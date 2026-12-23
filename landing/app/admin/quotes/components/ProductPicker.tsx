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
import WedgeInput, { SCAN_MISSED } from "../../inventory/components/WedgeInput";
import { searchProducts } from "./api";
import { ErrorBox, feedback, Pill } from "./StatusBits";
import { choiceBtn, field, labelStyle, muted, row, smallBtn, stack, toneBox } from "./styles";

/** The answer to a scan or a tap. The editor shows it next to its fixed bar: a scan is made from anywhere on the page. */
export type Said = { tone: "ok" | "warn" | "bad"; text: string };

export type ScanFn = (code: string) => void;

/**
 * Scans are looked up one after the other, so a fast scanner loses none and
 * they are applied in order. A product we already know needs no network.
 */
export function useProductScan({ known, onPick, say, onSeveral }: {
  known: Products;
  onPick: (p: ProductInfo, by: "scan" | "tap") => void;
  say: (m: Said) => void;
  onSeveral: (code: string, rows: ProductInfo[]) => void;
}): ScanFn {
  const ref = useRef({ known, onPick, say, onSeveral });
  useEffect(() => { ref.current = { known, onPick, say, onSeveral }; });
  const chain = useRef<Promise<void>>(Promise.resolve());
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [scan] = useState<ScanFn>(() => (raw: string) => {
    const bad = (text: string) => { feedback("bad"); ref.current.say({ tone: "bad", text }); };
    const one = async () => {
      if (!alive.current) return;
      const n = normalizeCode(raw);
      if (!n.ok) { bad(n.error); return; }
      const is = (p: ProductInfo) => codeMatchesProduct(n.code, p.sku, p.barcode);
      let hits = Object.values(ref.current.known).filter(is);
      if (hits.length !== 1) {
        const r = await searchProducts(n.code);
        if (!alive.current) return;
        if (!r.ok) { bad(`${n.code} לא נוסף. ${quoteErrorText(r.err)}`); return; }
        hits = r.data.filter(is);
      }
      if (!hits.length) { bad(`לא נמצא מוצר עם הקוד ${n.code}`); return; }
      if (hits.length > 1) { feedback("ok"); ref.current.say({ tone: "warn", text: "כמה מוצרים עם אותו קוד. בחרו אחד." }); ref.current.onSeveral(n.code, hits); return; }
      ref.current.onPick(hits[0], "scan");
    };
    chain.current = chain.current.then(one, one);
  });
  return scan;
}

export default function ProductPicker({ scan, say, several, onClearSeveral, onPick, autoFocus = false }: {
  scan: ScanFn;
  say: (m: Said) => void;
  /** One code, several products: the user chooses. */
  several: { code: string; rows: ProductInfo[] } | null;
  onClearSeveral: () => void;
  onPick: (p: ProductInfo, by: "scan" | "tap") => void;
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

  return (
    <div style={stack("0.6rem")}>
      <div style={{ display: "flex", gap: "0.45rem", alignItems: "end" }}>
        <div className="kt-q-scan" style={{ flex: 1, minWidth: 0 }}><WedgeInput onScan={scan} onMissed={() => { feedback("bad"); say({ tone: "bad", text: SCAN_MISSED }); }} listenGlobally={!camera} /></div>
        <button type="button" onClick={() => { setCamErr(""); setCamera(true); }} aria-label="סריקה במצלמה" style={{ ...smallBtn, minHeight: 48, padding: "0.4rem 0.7rem", flex: "0 0 auto" }}>מצלמה</button>
      </div>
      {camErr && <p role="alert" style={{ ...toneBox("warn") }}>{camErr}</p>}

      {several && (
        <div style={stack("0.4rem")} data-testid="q-several">
          <strong style={{ fontFamily: tokens.rubik, color: tokens.text }}>לקוד {several.code} יש כמה מוצרים:</strong>
          <Results rows={several.rows} onPick={(p) => { onClearSeveral(); onPick(p, "tap"); }} />
          <button type="button" onClick={onClearSeveral} style={{ ...smallBtn, justifySelf: "start" }}>ביטול</button>
        </div>
      )}
      <label style={labelStyle}>חיפוש מוצר לפי שם או קוד
        <input data-testid="q-product-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" enterKeyHint="search" autoFocus={autoFocus}
          onKeyDown={(e) => {
            // A scanner that types into this field ends with Enter: treat a code as a scan.
            const v = e.currentTarget.value.trim();
            if (e.key === "Enter" && /^\d{6,}$/.test(v)) { e.preventDefault(); setQ(""); scan(v); }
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
      {camera && <Scanner onDetected={(code) => { setCamera(false); scan(code); }} onClose={(e) => { setCamera(false); if (e) setCamErr(e); }} />}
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
