"use client";

// The bar at the bottom of a phone: the few places everybody goes to all day, under the thumb. On the catalogue, the
// orders and the management page. Not where another bar stands (an open product, picking, counting).

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { MouseEvent, ReactNode } from "react";
import { useAuth } from "../../lib/auth";
import { cartSum, useCart, wantCart } from "../../lib/cartStore";
import { countLabel, ils, num } from "../../lib/ui";
import { opensHere } from "../product/address";
import css from "./PhoneBar.module.css";

export const barItem = css.item;
export function BarFace({ icon, count = 0, children }: { icon: string; count?: number; children: ReactNode }) {
  return <><span aria-hidden="true" className={css.icon}>{icon}{count > 0 && <b className={css.count}>{num(count)}</b>}</span><span>{children}</span></>;
}
/** "העגלה", and what is in it when there is something. A manager who chooses products for somebody shows him the phone: he sees
 *  how many products there are, and the sum only at the end, in the cart. */
export function CartFace({ sum, products }: { sum: number; products?: number }) {
  if (products !== undefined) return <BarFace icon="🛒" count={products}>סיום הזמנה</BarFace>;
  return <BarFace icon="🛒">{sum > 0 ? <span className={css.sum}>{ils(sum)}</span> : "העגלה"}</BarFace>;
}
export const finishName = (products: number): string => (products > 0 ? `סיום הזמנה (${countLabel(products)})` : "סיום הזמנה");

/** `cart`: the catalogue has the cart itself, and its button opens it on the spot. */
export default function PhoneBar({ cart }: { cart?: ReactNode }) {
  const { session, isManager, seesQuotes } = useAuth();
  const lines = useCart();
  const path = (usePathname() ?? "").replace(/\/+$/, "");
  if (!session) return null;
  const to = (href: string, icon: string, name: string, onClick?: (e: MouseEvent) => void) => (
    <Link href={href} onClick={onClick} aria-current={path === href ? "page" : undefined} className={css.item}><BarFace icon={icon}>{name}</BarFace></Link>
  );
  const sum = cartSum(Object.values(lines)), products = isManager ? Object.keys(lines).length : undefined;
  return (
    <nav data-bottom-bar="" aria-label="הסרגל התחתון" className={css.bar}>
      {isManager && to("/admin", "🏠", "ניהול")}
      {to("/catalog", "🧸", "קטלוג")}
      {isManager && seesQuotes && to("/admin/quotes", "📋", "הצעות")}
      {cart ?? <Link href="/catalog" onClick={(e) => { if (opensHere(e)) wantCart(); }} aria-label={products !== undefined ? finishName(products) : sum > 0 ? `העגלה, ${ils(sum)}` : "העגלה"} className={css.item}><CartFace sum={sum} products={products} /></Link>}
      {!isManager && to("/account", "📦", "ההזמנות שלי")}
    </nav>
  );
}
