"use client";

// The menu of a manager across the top: four groups that always fit, also on the narrowest phone. A press opens the screens of a
// group as big buttons under it. (It was one long row to slide, and what stood outside the screen was missed: D-041.)
// Nobody else downloads it (SiteHeader.tsx loads it).

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { MONEY_PAGES } from "../../lib/config";
import { featureFlags as ff } from "../../lib/featureFlags";
import { startOrder } from "../../lib/newOrder";
import { opensHere } from "../product/address";
import NumberPad from "./NumberPad";
import css from "./ManagerMenu.module.css";

type Item = { href: string; icon: string; name: string; what: string; also?: string; on?: boolean };
const GROUPS: { icon: string; name: string; items: Item[] }[] = [
  { icon: "🛒", name: "הזמנות", items: [
    { href: "/catalog", icon: "➕", name: "הזמנה חדשה", what: "מהקטלוג, לכל לקוח", also: "/product" },
    { href: "/admin", icon: "📦", name: "כל ההזמנות", what: "מה נכנס, והדפסה" },
    { href: "/admin/quotes", icon: "📋", name: "הצעות מחיר", what: "ליקוט, תיקון והדפסה", on: ff.ff_quotes },
  ] },
  { icon: "💰", name: "כספים", items: [
    { href: "/admin/documents", icon: "🧾", name: "חשבוניות וזיכויים", what: "להוציא, לתקן ולבטל" },
    { href: "/admin/collect", icon: "💵", name: "גבייה", what: "מי חייב וכמה", on: MONEY_PAGES },
    { href: "/admin/reports", icon: "📊", name: "דוחות", what: "מכירות ולקוחות", on: MONEY_PAGES },
  ] },
  { icon: "👥", name: "לקוחות", items: [
    { href: "/admin/customers", icon: "🔍", name: "חיפוש והנחות", what: "כל הלקוחות" },
    { href: "/admin/customer", icon: "🪪", name: "כרטיס לקוח", what: "מה קנה וכמה חייב", on: MONEY_PAGES },
  ] },
  { icon: "🧸", name: "מוצרים", items: [
    { href: "/admin/prices", icon: "🏷️", name: "מחירים", what: "פריטים ומחירים" },
    { href: "/admin/inventory", icon: "🔢", name: "מלאי", what: "ספירה ועדכון", on: ff.ff_inventory_count },
    { href: "/admin/finished", icon: "🚫", name: "מוצרים שנגמרו", what: "להוריד או להחזיר" },
    { href: "/admin/hidden", icon: "🙈", name: "הסתרה מהאתר", what: "קטגוריות ומוצרים" },
  ] },
];

export default function ManagerMenu() {
  const path = (usePathname() ?? "").replace(/\/+$/, "");
  const [open, setOpen] = useState<{ at: number; path: string } | null>(null);
  const nav = useRef<HTMLElement>(null);
  // On another page it is closed.
  const at = open && open.path === path ? open.at : null;
  useEffect(() => {
    if (at === null) return;
    const outside = (e: PointerEvent) => { if (!nav.current?.contains(e.target as Node)) setOpen(null); };
    const key = (e: KeyboardEvent) => { if (e.key !== "Escape") return; setOpen(null); nav.current?.querySelectorAll<HTMLElement>("button")[at]?.focus(); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", key); };
  }, [at]);
  return (
    <nav ref={nav} aria-label="תפריט הניהול" className={css.menu}>
      <ul className={css.row}>
        {GROUPS.map((g, i) => (
          <li key={g.name}>
            {/* The management page has tabs of the same names: whoever hears them must know which is which. */}
            <button type="button" aria-label={`${g.name}, מסכים`} aria-expanded={at === i} aria-controls="kt-manager-group" data-here={g.items.some((x) => x.href === path || x.also === path) || undefined}
              onClick={() => setOpen(at === i ? null : { at: i, path })} className={css.group}>
              <span aria-hidden="true" className={css.groupIcon}>{g.icon}</span>{g.name}<span aria-hidden="true" className={css.arrow}>▾</span>
            </button>
          </li>
        ))}
      </ul>
      {at !== null && (
        <ul id="kt-manager-group" aria-label={GROUPS[at].name} className={css.panel}>
          {GROUPS[at].items.map((x) => x.on !== false && (
            <li key={x.href}>
              {/* The page he is on already: the panel closes, nothing else happens. */}
              <Link href={x.href} onClick={(e) => { setOpen(null); if (x.href === "/catalog" && opensHere(e)) startOrder(); }} aria-current={path === x.href ? "page" : path === x.also ? "true" : undefined} className={css.item}>
                <span aria-hidden="true" className={css.icon}>{x.icon}</span><span><b>{x.name}</b><small>{x.what}</small></span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <NumberPad />
    </nav>
  );
}
