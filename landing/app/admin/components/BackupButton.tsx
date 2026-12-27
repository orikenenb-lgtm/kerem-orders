"use client";

// "הורדת גיבוי לאקסל": orders, customers, products and quotes from our own
// database, made into a file on this phone. Everything or nothing: what cannot be
// read is said by name, and then there is no file (lib/backup.ts).

import { useEffect, useRef, useState } from "react";
import { BackupError, readBackup, type BackupDb } from "../../../lib/backup";
import { supabase } from "../../../lib/supabaseClient";
import { tokens } from "../../../lib/ui";
import { howMany } from "./people";

export default function BackupButton({ style }: { style: React.CSSProperties }) {
  const [doing, setDoing] = useState("");
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

  const run = async () => {
    if (doing) return;
    setSaid(null);
    setDoing("מתחיל…");
    try {
      const data = await readBackup(supabase as unknown as BackupDb, setDoing);
      if (!here.current) return;
      setDoing("מכין את הקובץ…");
      const [{ backupFileName, buildBackupWorkbook }, { downloadWorkbook }] = await Promise.all([import("../../../lib/backupExcel"), import("../../../lib/inventoryExcel")]);
      // Thousands of rows keep the phone busy for seconds: let it draw the words first.
      await new Promise((ok) => setTimeout(ok, 50));
      await downloadWorkbook(buildBackupWorkbook(data), backupFileName(data.at));
      setSaid({ ok: true, text: `הגיבוי ירד: ${howMany(data.orders.length, "הזמנה אחת", "הזמנות")}, ${howMany(data.customers.length, "לקוח אחד", "לקוחות")}, ${howMany(data.products.length, "מוצר אחד", "מוצרים")}, ${howMany(data.quotes.length, "הצעת מחיר אחת", "הצעות מחיר")}. הקובץ נמצא ב״הורדות״ של המכשיר.` });
    } catch (e) {
      setSaid({ ok: false, text: e instanceof BackupError
        ? `לא הצלחנו לקרוא את ${e.what}, ולכן לא ירד קובץ. בדקו את החיבור ונסו שוב.`
        : "לא הצלחנו ליצור את הקובץ, ולכן לא ירד כלום. נסו שוב." });
    } finally {
      setDoing("");
    }
  };

  return (
    <>
      <button type="button" onClick={() => void run()} disabled={!!doing} style={{ ...style, minHeight: 44, whiteSpace: "nowrap", opacity: doing ? 0.6 : 1 }}>
        {doing || "הורדת גיבוי לאקסל"}
      </button>
      {said && (
        <p role={said.ok ? "status" : "alert"} style={{ flexBasis: "100%", margin: 0, fontFamily: tokens.assistant, fontSize: "0.9rem", lineHeight: 1.6, overflowWrap: "anywhere", color: said.ok ? "#1A7A4D" : "#C0143C" }}>
          {said.text}
        </p>
      )}
    </>
  );
}
