"use client";

import Link from "next/link";
import { useAuth } from "../../../lib/auth";
import ui from "../p.module.css";

/** Where the price of this product is. The page is the same for everybody, and it has
 *  none: a guest reads how to get an account, a customer goes on to his own price. */
export default function PriceBox({ id }: { id: string }) {
  const { session } = useAuth();
  return (
    <section aria-label="מחירים והזמנה" className={ui.ctaBox}>
      {session ? (
        <>
          <p className={ui.ctaTitle}>אתם מחוברים — המחיר וההזמנה בקטלוג הלקוחות</p>
          <div className={ui.ctaRow}>
            <Link href={`/product/?id=${id}`} className={ui.btnPrimary}>למחיר ולהזמנה</Link>
          </div>
        </>
      ) : (
        <>
          <p className={ui.ctaTitle}>המחירים מוצגים ללקוחות עסקיים רשומים</p>
          <p className={ui.ctaText}>
            פותחים חשבון סיטונאי בחינם, ורואים את המחירים ומזמינים אונליין מכל הקטלוג.
          </p>
          <div className={ui.ctaRow}>
            <Link href="/register" className={ui.btnPrimary}>פתיחת חשבון סיטונאי</Link>
            <Link href="/login" className={ui.btnGhost}>התחברות ללקוחות</Link>
          </div>
        </>
      )}
    </section>
  );
}
