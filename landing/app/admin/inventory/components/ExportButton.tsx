"use client";

// "ייצוא לאקסל": asks the server for the export (inv_export_count /
// inv_export_stock — the server decides whether prices and costs are in it),
// builds the .xlsx in the browser and downloads it. exceljs is loaded only
// on click. Any failure is a Hebrew message; nothing crashes.

import { useEffect, useRef, useState } from "react";
import { BACKEND_MISSING_TEXT, itemsHe, rpcErrorText } from "../../../../lib/inventory";
import { exportCount, exportStock } from "./api";
import { msgStyle, secondaryBtn } from "./styles";

export default function ExportButton({ kind, countId, label }: {
  kind: "count" | "stock";
  countId?: string;
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  const run = async () => {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      if (kind === "count") {
        if (!countId) throw new Error("no count");
        const r = await exportCount(countId);
        if (!mountedRef.current) return;
        if (!r.ok) {
          setMsg({ ok: false, text: `הייצוא נכשל: ${r.err.kind === "missing_backend" ? BACKEND_MISSING_TEXT : rpcErrorText(r.err)}` });
          return;
        }
        if (r.data.lines.length === 0) {
          setMsg({ ok: false, text: "עוד לא הוכנסו פריטים לספירה הזאת — אין מה לייצא. סורקים או מחפשים פריט, שומרים כמות, ואז מייצאים." });
          return;
        }
        const x = await import("../../../../lib/inventoryExcel");
        const name = x.countFileName(new Date(r.data.count.created_at ?? Date.now()));
        await x.downloadWorkbook(x.buildCountWorkbook(r.data), name);
        if (mountedRef.current) setMsg({ ok: true, text: `הקובץ ${name} ירד (${itemsHe(r.data.lines.length)}).` });
      } else {
        const r = await exportStock();
        if (!mountedRef.current) return;
        if (!r.ok) {
          setMsg({ ok: false, text: `הייצוא נכשל: ${r.err.kind === "missing_backend" ? BACKEND_MISSING_TEXT : rpcErrorText(r.err)}` });
          return;
        }
        const x = await import("../../../../lib/inventoryExcel");
        const name = x.stockFileName();
        await x.downloadWorkbook(x.buildStockWorkbook(r.data), name);
        if (mountedRef.current) setMsg({ ok: true, text: `הקובץ ${name} ירד (${r.data.products.length.toLocaleString("he-IL")} מוצרים).` });
      }
    } catch {
      if (mountedRef.current) setMsg({ ok: false, text: "הייצוא נכשל — לא הצלחנו ליצור את הקובץ. נסו שוב." });
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const text = label ?? (kind === "count" ? "ייצוא הספירה לאקסל" : "ייצוא כל המלאי לאקסל");
  return (
    <div style={{ display: "grid", gap: "0.4rem" }}>
      <button type="button" data-testid={`inv-export-${kind}`} onClick={() => void run()} disabled={busy}
        style={{ ...secondaryBtn, minHeight: 48, opacity: busy ? 0.6 : 1 }}>
        {busy ? "מכין קובץ…" : text}
      </button>
      {msg && <p role={msg.ok ? "status" : "alert"} style={msgStyle(msg.ok)}>{msg.text}</p>}
    </div>
  );
}
