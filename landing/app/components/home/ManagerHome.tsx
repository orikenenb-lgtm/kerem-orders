"use client";

// What a manager sees when he opens the site: his work in big buttons, instead of the words for customers. An order that he began
// stands first. Nobody else downloads it (LandingV2.tsx).

import Link from "next/link";
import PhoneBar from "../PhoneBar";
import { useAuth } from "../../../lib/auth";
import { useCart, wantCart } from "../../../lib/cartStore";
import { MONEY_PAGES } from "../../../lib/config";
import { featureFlags as ff } from "../../../lib/featureFlags";
import { startOrder } from "../../../lib/newOrder";
import { countHe } from "../../../lib/ui";
import { useWaiting } from "../../../lib/waiting";
import { opensHere } from "../../product/address";
import css from "./ManagerHome.module.css";

const PLACES = [
  { href: "/admin", icon: "📦", name: "הזמנות", what: "מה נכנס, והדפסה", on: true },
  { href: "/admin/quotes", icon: "📋", name: "הצעות מחיר", what: "ליקוט, תיקון והדפסה", on: ff.ff_quotes },
  { href: "/admin/documents", icon: "🧾", name: "חשבוניות וזיכויים", what: "להוציא, לתקן ולבטל", on: true },
  { href: "/admin/customers", icon: "👥", name: "לקוחות", what: "חיפוש והנחות", on: true },
  { href: "/admin/collect", icon: "💰", name: "גבייה", what: "מי חייב וכמה", on: MONEY_PAGES },
  { href: "/admin/inventory", icon: "🔢", name: "מלאי", what: "ספירה ועדכון", on: ff.ff_inventory_count },
];

export default function ManagerHome() {
  const { profile } = useAuth();
  const waiting = useWaiting(); // orders that customers made themselves; null = not known
  const products = Object.keys(useCart()).length, name = (profile?.full_name ?? "").trim().split(/\s+/)[0];
  return (
    <>
      <h1 className={css.hello}>שלום{name ? ` ${name}` : ""}, מה עושים?</h1>
      {products > 0 && (
        <Link href="/catalog" onClick={() => wantCart()} className={`${css.big} ${css.go}`}>
          <span aria-hidden="true" className={css.bigIcon}>▶</span><span><b>המשך ההזמנה</b><small>{countHe(products, "מוצר אחד בפנים", "מוצרים בפנים")}</small></span>
        </Link>
      )}
      <Link href="/catalog" onClick={(e) => { if (opensHere(e)) startOrder(); }} className={css.big}>
        <span aria-hidden="true" className={css.bigIcon}>🛒</span><span><b>{products > 0 ? "הוספת מוצרים" : "הזמנה חדשה"}</b><small>{products > 0 ? "חזרה לקטלוג" : "בוחרים לקוח, ואז מוצרים"}</small></span>
      </Link>
      <ul className={css.grid}>
        {PLACES.map((x) => x.on && (
          <li key={x.href}><Link href={x.href} className={css.place}><span aria-hidden="true" className={css.icon}>{x.icon}</span><b>{x.name}</b>{x.href === "/admin" && waiting ? <small className={css.waiting}>{countHe(waiting, "אחת מחכה לאישור", "מחכות לאישור")}</small> : <small>{x.what}</small>}</Link></li>
        ))}
      </ul>
      <PhoneBar />
    </>
  );
}
