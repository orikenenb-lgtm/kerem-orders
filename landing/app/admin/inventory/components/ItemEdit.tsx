"use client";

// "עריכת פריט": name / barcode / sku / price / description. Rivhit is the source of truth and the
// 15-minute sync overwrites these fields, so the site NEVER edits them locally:
// a request is recorded (inv_request_item_edit), then inventory-sync writes it
// to Rivhit, reads it back, and only then updates the site.

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { tokens } from "../../../../lib/ui";
import { buildItemEdit, canCloseEdit, CLOSE_EDIT_WARNING, editErrorHe, editStatusLabel, rpcErrorText, validateSkipNote } from "../../../../lib/inventory";
import { closeItemEdit, fetchEditRequest, fetchItemDetails, fetchOpenEditRequest, invokeSync, isMove, requestItemEdit, withMove, type EditRequest, type ItemDetails, type Product } from "./api";
import ItemPhoto from "./ItemPhoto";
import Said from "./Said";
import { card, ERR, field, h2, labelStyle, note, pill, secondaryBtn, bigBtn, WARN } from "./styles";

// Rivhit's own screens call the item name "תיאור פריט" and show the part number (item_part_num) as the "ברקוד".
const FIELD_HE = { name: "תיאור פריט", barcode: "ברקוד נוסף", sku: "ברקוד / מק״ט", price: "מחיר", description: "תיאור מורחב" } as const;
const waits = (r: EditRequest | null): boolean => !!r?.retry_at && (r.status === "pending" || r.status === "unknown");
const WAITS = "נשמר באתר. רווחית לא עונה עכשיו, והשינוי ייכנס אליה לבד כשתחזור.";
const fmtPrice = (n: number | null | undefined) => (n == null ? "" : Number(n).toFixed(2).replace(/\.00$/, ""));

export default function ItemEdit({ product, simulation, onClose, onSaved, initialBarcode, initialSku }: {
  product: Product;
  simulation: boolean;
  onClose: () => void;
  /** The item is different now: its fields in Rivhit, or its photo. */
  onSaved?: () => void;
  /** Quick fix from a scan: the scanned code, pre-filled (still shown before/after and only sent on the button). */
  initialBarcode?: string;
  initialSku?: string;
}) {
  const [name, setName] = useState(product.name);
  const [barcode, setBarcode] = useState(initialBarcode ?? product.barcode ?? "");
  const [sku, setSku] = useState(initialSku ?? product.sku ?? "");
  // Price + description: loaded once; null = not available → fields hidden.
  const [details, setDetails] = useState<ItemDetails | null>(null);
  const [price, setPrice] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [req, setReq] = useState<EditRequest | null>(null);
  const [closing, setClosing] = useState<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  // It opens under the item, often below the screen.
  const box = useRef<HTMLElement | null>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: "start" }); }, []);

  useEffect(() => {
    let live = true;
    void fetchItemDetails(product.product_id).then((d) => {
      if (!live || !d) return;
      setDetails(d);
      setPrice(fmtPrice(d.price));
      setDescription(d.description);
    });
    return () => { live = false; };
  }, [product.product_id]);

  // A request already open for this product (e.g. stuck in "דורש בדיקה") is
  // shown first, so it can be retried or closed.
  useEffect(() => {
    let live = true;
    void fetchOpenEditRequest(product.product_id).then((r) => { if (live && r) setReq((cur) => cur ?? r); });
    return () => { live = false; };
  }, [product.product_id]);

  /** Close a stuck request (pending / unknown / failed → cancelled). Writes nothing to Rivhit. */
  const closeReq = async () => {
    if (!req || busy || closing === null) return;
    const v = validateSkipNote(closing);
    if (!v.ok) { setMsg({ ok: false, text: v.error }); return; }
    setBusy(true);
    setMsg(null);
    const r = await closeItemEdit(req.id, v.note);
    const row = await fetchEditRequest(req.id);
    if (!mountedRef.current) return;
    setBusy(false);
    if (row) setReq(row);
    if (!r.ok) { setMsg({ ok: false, text: rpcErrorText(r.err) }); return; }
    setClosing(null);
    if (req.local_at) onSaved?.();
    setMsg({ ok: true, text: req.local_at ? "הבקשה נסגרה, והאתר חזר למה שהיה לפני השינוי." : "הבקשה נסגרה. שום דבר לא שונה ברווחית או באתר בעקבות הסגירה." });
  };

  const built = details
    ? buildItemEdit(
        { name: product.name, barcode: product.barcode, sku: product.sku, price: details.price, description: details.description },
        { name, barcode, sku, price, description })
    : buildItemEdit({ name: product.name, barcode: product.barcode, sku: product.sku }, { name, barcode, sku });
  const current = {
    name: product.name, barcode: product.barcode ?? "", sku: product.sku ?? "",
    price: details?.price != null ? `₪${fmtPrice(details.price)}` : "", description: details?.description ?? "",
  };
  const parsedPrice = price.trim().replace(",", ".");
  const next = {
    name: name.trim(), barcode: barcode.trim(), sku: sku.trim(),
    price: parsedPrice ? `₪${fmtPrice(Number(parsedPrice))}` : "", description: description.trim(),
  };
  const isLtr = (k: string) => k === "barcode" || k === "sku" || k === "price";

  const apply = async (requestId: string) => {
    const r = await invokeSync<{ status?: string } | null>({ action: "apply_item_edit", request_id: requestId });
    const row = await fetchEditRequest(requestId);
    if (!mountedRef.current) return;
    setBusy(false);
    if (row) setReq(row);
    if (!r.ok) {
      setMsg({ ok: false, text: r.err.kind === "network"
        ? "הבקשה נשמרה, אבל העדכון ברווחית לא התחיל (אין חיבור). לחצו ״נסו שוב״."
        : `הבקשה נשמרה, אבל העדכון ברווחית נכשל: ${rpcErrorText(r.err)}` });
      return;
    }
    const st = row?.status ?? r.data?.status;
    if (waits(row)) { if (row?.local_at) onSaved?.(); setMsg({ ok: true, text: WAITS }); return; }
    if (st === "done") { onSaved?.(); setMsg({ ok: true, text: simulation ? "הושלם (סימולציה — שום דבר לא השתנה ברווחית או באתר)." : "הושלם: הפריט עודכן ברווחית ואחר כך באתר." }); }
    else if (st === "unknown") setMsg({ ok: false, text: "לא ידוע אם רווחית קלטה את השינוי. לחצו ״בדיקה חוזרת״ — זה בטוח, השינוי לא ייכתב פעמיים." });
    else if (st === "failed") setMsg({ ok: false, text: `רווחית דחתה את השינוי${row?.last_error ? `: ${editErrorHe(row.last_error)}` : ""}. שום דבר לא השתנה.` });
    // Rivhit did not answer the first question: the request waits, and nobody sends it by himself.
    else if (st === "pending") setMsg({ ok: false, text: "הבקשה נשמרה, אבל רווחית לא ענתה ושום דבר עוד לא השתנה. לחצו ״נסו שוב״." });
    else setMsg({ ok: true, text: "הבקשה נשלחה ומתעדכנת." });
  };

  const submit = async () => {
    if (!built.ok || busy) return;
    setBusy(true);
    setMsg(null);
    const r = await requestItemEdit(product.product_id, built.params);
    if (!mountedRef.current) return;
    if (!r.ok) {
      if (r.err.kind === "edit_pending" || r.err.kind === "unique") {
        const pendingId = r.err.kind === "edit_pending" ? r.err.requestId : null;
        const open = pendingId ? await withMove(await fetchEditRequest(pendingId)) : await fetchOpenEditRequest(product.product_id);
        if (!mountedRef.current) return;
        setBusy(false);
        if (open) setReq(open);
        setMsg({ ok: false, text: "כבר יש בקשת עריכה פתוחה לפריט הזה. אפשר להמשיך אותה (״נסו שוב״) לפני שמבקשים שינוי חדש." });
        return;
      }
      setBusy(false);
      setMsg({ ok: false, text: rpcErrorText(r.err) });
      return;
    }
    setReq({ id: r.data, status: "pending", last_error: null, finished_at: null });
    await apply(r.data);
  };

  const retry = async () => {
    if (!req || busy) return;
    setBusy(true);
    setMsg(null);
    await apply(req.id);
  };

  const label = req ? editStatusLabel(waits(req) ? "pending" : req.status) : null;
  // Somebody pressed "נגמר" for this product. The buttons of this form would finish that, and call it an edit.
  const moving = isMove(req);
  const open = req && !moving && (req.status === "pending" || req.status === "unknown");
  // Read by the count screen: a scan does not throw this away.
  const unsent = busy || !!open || (!req && (name !== product.name || barcode !== (product.barcode ?? "") || sku !== (product.sku ?? "")
    || (!!details && (price !== fmtPrice(details.price) || description !== details.description))));

  return (
    <section ref={box} aria-label="עריכת פריט" data-unsent={unsent ? "" : undefined} style={{ ...card, display: "grid", gap: "0.8rem" }}>
      <h2 style={h2}>עריכת פריט</h2>
      <p style={note}>
        השינוי נעשה קודם ברווחית, ואחרי שהיא מאשרת הוא מופיע באתר. כשרווחית לא עונה הוא מופיע באתר מיד, ונכנס אליה לבד כשהיא חוזרת.
        {simulation ? " כרגע מצב סימולציה: שום דבר לא נכתב ברווחית." : ""}
      </p>
      <label style={labelStyle}>תיאור פריט (שם הפריט ברווחית)
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoComplete="off" style={field} disabled={busy || !!req} />
      </label>
      <label style={labelStyle}>ברקוד נוסף (שדה נפרד; ריק = למחוק)
        <input value={barcode} onChange={(e) => setBarcode(e.target.value)} maxLength={15} dir="ltr" autoComplete="off" spellCheck={false} style={{ ...field, textAlign: "left" }} disabled={busy || !!req} />
      </label>
      <label style={labelStyle}>ברקוד / מק״ט (מה שרווחית מציגה כ״ברקוד״, ומה שנסרק)
        <input value={sku} onChange={(e) => setSku(e.target.value)} maxLength={15} dir="ltr" autoComplete="off" spellCheck={false} style={{ ...field, textAlign: "left" }} disabled={busy || !!req} />
      </label>
      {details && (
        <>
          <label style={labelStyle}>מחיר בסיס ברווחית (₪) — משנה את המחיר לכל הלקוחות
            <input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" maxLength={9} dir="ltr" autoComplete="off" style={{ ...field, textAlign: "left" }} disabled={busy || !!req} />
          </label>
          <label style={labelStyle}>תיאור מורחב (עד 500 תווים)
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} rows={3} style={{ ...field, minHeight: 80, resize: "vertical" }} disabled={busy || !!req} />
          </label>
        </>
      )}

      {built.ok ? (
        <div role="table" aria-label="לפני ואחרי" style={{ display: "grid", gap: "0.3rem", fontFamily: tokens.assistant, fontSize: "0.9rem" }}>
          {built.changed.map((k) => (
            <div role="row" key={k} style={{ display: "grid", gridTemplateColumns: "4.5rem 1fr", gap: "0.4rem", alignItems: "baseline" }}>
              <span role="rowheader" style={{ color: tokens.dim }}>{FIELD_HE[k]}</span>
              <span role="cell" style={{ overflowWrap: "anywhere" }}>
                <span dir={isLtr(k) ? "ltr" : "rtl"} style={{ textDecoration: "line-through", color: tokens.dim }}>{current[k] || "(ריק)"}</span>
                {" ← "}
                <strong dir={isLtr(k) ? "ltr" : "rtl"}>{next[k] || "(ריק)"}</strong>
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p style={note}>{built.error}</p>
      )}

      {moving && (
        <p role="note" style={{ ...note, color: WARN, fontSize: "0.92rem" }}>
          יש למוצר הזה העברה ל״{req?.new_category || "ניגמרים"}״ שעוד לא הסתיימה, ולכן אי אפשר לשנות אותו עכשיו.
          ממשיכים אותה או מבטלים אותה במסך <Link href="/admin/finished" style={{ color: tokens.accent, display: "inline-block", padding: "0.7rem 0", margin: "-0.7rem 0" }}>״מוצרים שנגמרו״</Link>.
        </p>
      )}
      {label && !moving && (
        <div role="status" style={{ fontFamily: tokens.assistant, fontSize: "0.92rem", color: tokens.text }}>
          מצב הבקשה: <span style={pill(label)}>{label}</span>
        </div>
      )}
      {msg && !moving ? <Said m={msg} /> : waits(req) && !moving && <Said m={{ ok: true, text: WAITS }} />}

      {moving ? null : !req ? (
        <button type="button" onClick={() => void submit()} disabled={!built.ok || busy} style={bigBtn(!built.ok || busy)}>
          {busy ? "שולח…" : "שליחת השינוי לרווחית"}
        </button>
      ) : open ? (
        <button type="button" onClick={() => void retry()} disabled={busy} style={bigBtn(busy)}>
          {busy ? "בודק…" : waits(req) ? "לבדוק עכשיו מול רווחית" : req.status === "unknown" ? "בדיקה חוזרת" : "נסו שוב"}
        </button>
      ) : req.status === "cancelled" || req.status === "failed" ? (
        <button type="button" onClick={() => { setReq(null); setMsg(null); }} disabled={busy} style={secondaryBtn}>בקשה חדשה</button>
      ) : null}
      {/* Nothing of it was sent yet: another change goes with it. */}
      {open && req.status === "pending" && req.local_at && <button type="button" onClick={() => { setReq(null); setMsg(null); }} disabled={busy} style={secondaryBtn}>שינוי נוסף</button>}
      {/* A refused one is over already. */}
      {req && !moving && req.status !== "failed" && canCloseEdit(req.status) && closing === null && (
        <button type="button" onClick={() => { setClosing(""); setMsg(null); }} disabled={busy} style={{ ...secondaryBtn, color: ERR }}>סגירת הבקשה</button>
      )}
      {req && closing !== null && (
        <div role="group" aria-label="סגירת בקשת העריכה" style={{ display: "grid", gap: "0.45rem", border: "1px solid rgba(180,83,9,0.4)", background: "rgba(180,83,9,0.06)", borderRadius: 12, padding: "0.7rem" }}>
          <p role="note" style={{ ...note, color: WARN, fontSize: "0.9rem" }}>{CLOSE_EDIT_WARNING}</p>
          <label style={labelStyle}>סיבה (חובה, 3–500 תווים)
            <textarea value={closing} onChange={(e) => setClosing(e.target.value)} maxLength={500} rows={2} style={{ ...field, minHeight: 64, resize: "vertical" }} />
          </label>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <button type="button" onClick={() => void closeReq()} disabled={busy || !validateSkipNote(closing).ok}
              style={{ ...secondaryBtn, color: ERR, opacity: busy || !validateSkipNote(closing).ok ? 0.55 : 1 }}>אישור סגירת הבקשה</button>
            <button type="button" onClick={() => setClosing(null)} disabled={busy} style={{ ...secondaryBtn, color: tokens.body }}>ביטול</button>
          </div>
        </div>
      )}
      <ItemPhoto productId={product.product_id} productName={product.name} rotation={product.rotation_override} onSaved={onSaved} />
      <button type="button" onClick={onClose} disabled={busy} style={secondaryBtn}>סגירה</button>
    </section>
  );
}
