"use client";

// The management page on a phone: every screen is one big button. On a computer the tabs and the list are enough.

import Link from "next/link";
import { useState } from "react";
import { featureFlags as ff } from "../../../lib/featureFlags";
import css from "./Tiles.module.css";

type Tile = { href: string; icon: string; name: string; what: string; on?: boolean };
const MAIN: Tile[] = [
  { href: "/catalog", icon: "🛒", name: "הזמנה ללקוח", what: "לכל לקוח, בכל סכום" },
  { href: "/admin/quotes", icon: "📋", name: "הצעות מחיר", what: "ליקוט ותיקון", on: ff.ff_quotes },
  { href: "/admin/documents", icon: "🧾", name: "חשבוניות וזיכויים", what: "להוציא, לתקן ולבטל" },
  { href: "/admin/inventory", icon: "🔢", name: "ספירת מלאי", what: "ספירה ועדכון ברווחית", on: ff.ff_inventory_count },
  { href: "/admin/finished", icon: "🚫", name: "מוצרים שנגמרו", what: "להוריד או להחזיר" },
  { href: "/admin/customers", icon: "👥", name: "לקוחות", what: "חיפוש והנחות" },
  { href: "/admin/collect", icon: "💰", name: "גבייה", what: "מי חייב וכמה" },
  { href: "/admin/reports", icon: "📊", name: "דוחות", what: "מכירות ולקוחות" },
  { href: "/admin/prices", icon: "🏷️", name: "מחירים", what: "שינוי מחיר" },
];
const MORE: Tile[] = [
  { href: "/admin/?tab=products", icon: "🔄", name: "קטלוג ורווחית", what: "עדכון ובדיקה" },
  { href: "/admin/hidden", icon: "🙈", name: "הסתרה מהאתר", what: "קטגוריות ומוצרים" },
  { href: "/admin/collections", icon: "🔗", name: "קישור לרשת", what: "קטלוג ללקוח" },
  { href: "/admin/team", icon: "🔑", name: "הרשאות", what: "מי רואה מה" },
  { href: "/admin/agents", icon: "🧑‍💼", name: "סוכנים", what: "פתיחת סוכן" },
  { href: "/admin/images-review", icon: "🖼️", name: "יישור תמונות", what: "תמונות הפוכות" },
  { href: "/admin/?tab=customers", icon: "✅", name: "חיבור לרווחית", what: "לקוחות שנרשמו" },
];

export default function Tiles() {
  const [more, setMore] = useState(false);
  const draw = (t: Tile) => t.on !== false && (
    <li key={t.href}>
      <Link href={t.href} className={css.tile}><span aria-hidden="true" className={css.icon}>{t.icon}</span><span className={css.name}>{t.name}</span><span className={css.what}>{t.what}</span></Link>
    </li>
  );
  return (
    <nav aria-label="מסכי הניהול" className={css.tiles}>
      <ul className={css.grid}>
        {MAIN.map(draw)}
        <li><button type="button" aria-expanded={more} onClick={() => setMore((x) => !x)} className={css.tile}><span aria-hidden="true" className={css.icon}>{more ? "✕" : "⋯"}</span><span className={css.name}>{more ? "פחות" : "עוד"}</span><span className={css.what}>הסתרה, הרשאות, תמונות</span></button></li>
        {more && MORE.map(draw)}
      </ul>
    </nav>
  );
}
