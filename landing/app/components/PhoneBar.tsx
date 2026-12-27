"use client";

// The bar at the bottom of a phone: the few places everybody goes to all day, under the thumb. On the catalogue, the
// orders and the management page. Not where another bar stands (an open product, picking, counting).

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { MouseEvent, ReactNode } from "react";
import { useAuth } from "../../lib/auth";
import { cartSum, useCart, wantCart } from "../../lib/cartStore";
import { ils } from "../../lib/ui";
import { opensHere } from "../product/address";
import css from "./PhoneBar.module.css";

export const barItem = css.item;
export function BarFace({ icon, children }: { icon: string; children: ReactNode }) {
  return <><span aria-hidden="true" className={css.icon}>{icon}</span><span>{children}</span></>;
}
/** "העגלה", and what is in it when there is something. */
export function CartFace({ sum }: { sum: number }) {
  return <BarFace icon="🛒">{sum > 0 ? <span className={css.sum}>{ils(sum)}</span> : "העגלה"}</BarFace>;
}

/** `cart`: the catalogue has the cart itself, and its button opens it on the spot. */
export default function PhoneBar({ cart }: { cart?: ReactNode }) {
  const { session, isManager, seesQuotes } = useAuth();
  const lines = useCart();
  const path = (usePathname() ?? "").replace(/\/+$/, "");
  if (!session) return null;
  const to = (href: string, icon: string, name: string, onClick?: (e: MouseEvent) => void) => (
    <Link href={href} onClick={onClick} aria-current={path === href ? "page" : undefined} className={css.item}><BarFace icon={icon}>{name}</BarFace></Link>
  );
  const sum = cartSum(Object.values(lines));
  return (
    <nav aria-label="הסרגל התחתון" className={css.bar}>
      {isManager && to("/admin", "🏠", "ניהול")}
      {to("/catalog", "🧸", "קטלוג")}
      {isManager && seesQuotes && to("/admin/quotes", "📋", "הצעות")}
      {cart ?? <Link href="/catalog" onClick={(e) => { if (opensHere(e)) wantCart(); }} aria-label={sum > 0 ? `העגלה, ${ils(sum)}` : "העגלה"} className={css.item}><CartFace sum={sum} /></Link>}
      {!isManager && to("/account", "📦", "ההזמנות שלי")}
    </nav>
  );
}
