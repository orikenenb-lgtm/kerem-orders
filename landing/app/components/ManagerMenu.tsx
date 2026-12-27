"use client";

// The menu of a manager across the top, in the words of Rivhit. On every management page and in the catalogue; nobody else
// downloads it (SiteHeader.tsx loads it). It scrolls away with the page: on a phone the products need the place.

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useLayoutEffect, useRef } from "react";
import { MONEY_PAGES } from "../../lib/config";
import { featureFlags as ff } from "../../lib/featureFlags";
import css from "./ManagerMenu.module.css";

type Item = { href: string; name: string; also?: string; on?: boolean };
const ITEMS: Item[] = [
  { href: "/catalog", name: "הזמנה חדשה", also: "/product" },
  { href: "/admin", name: "הזמנות" },
  { href: "/admin/quotes", name: "הצעות מחיר", on: ff.ff_quotes },
  { href: "/admin/print", name: "חשבוניות" },
  { href: "/admin/customers", name: "לקוחות" },
  { href: "/admin/prices", name: "פריטים ומחירים" },
  { href: "/admin/inventory", name: "מלאי", on: ff.ff_inventory_count },
  { href: "/admin/collect", name: "גבייה", on: MONEY_PAGES },
  { href: "/admin/reports", name: "דוחות", on: MONEY_PAGES },
];

export default function ManagerMenu() {
  const path = (usePathname() ?? "").replace(/\/+$/, "");
  const row = useRef<HTMLUListElement>(null);
  // On a phone the row is wider than the screen: the page he is on stands in the middle. Only the row moves, never the page.
  useLayoutEffect(() => {
    const ul = row.current, here = ul?.querySelector("[aria-current]");
    if (!ul || !here) return;
    const a = here.getBoundingClientRect(), b = ul.getBoundingClientRect();
    ul.scrollLeft += a.left + a.width / 2 - (b.left + b.width / 2);
  }, [path]);
  return (
    <nav aria-label="תפריט הניהול" className={css.menu}>
      <ul ref={row} className={css.row}>
        {ITEMS.map((x) => x.on !== false && (
          <li key={x.href}>
            <Link href={x.href} aria-current={path === x.href ? "page" : path === x.also ? "true" : undefined} className={css.item}>{x.name}</Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
