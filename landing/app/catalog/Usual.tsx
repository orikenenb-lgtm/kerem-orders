"use client";

// "מה שאתם קונים בדרך כלל": one row at the top of a customer's catalogue. Each product with one press for the same quantity as the
// last time, and one press for all that is in the row. Nothing at all for a guest, a manager, or somebody we know nothing about.

import { useMemo } from "react";
import ProductImage from "../components/ProductImage";
import { useAuth } from "../../lib/auth";
import { putInCart, useCart, useCartQty } from "../../lib/cartStore";
import type { CatalogRow } from "../../lib/catalogStore";
import { useShopCatalog } from "../../lib/orderFor";
import { ils, num } from "../../lib/ui";
import { useUsual, type UsualRow } from "../../lib/usual";
import { priceOf } from "./price";
import css from "./usual.module.css";

/** One row, not a second catalogue. */
const MOST = 12;
type Item = UsualRow & { row: CatalogRow; pays: number };
/** What is in the cart already stays: a second press adds nothing. */
const put = (x: Item) => putInCart(x.row, x.pays, (have) => Math.max(have, x.last));

export default function Usual() {
  const { session, profile, isManager, isAgent } = useAuth();
  const usual = useUsual(session && profile && !isManager && !isAgent ? session.user.id : null);
  const { byId, priceMap, discount } = useShopCatalog();
  const items = useMemo(() => usual.flatMap((u): Item[] => {
    const row = byId.get(u.id), pays = row ? priceOf(row, { priceMap, discount }).pays : null;
    return row && pays !== null ? [{ ...u, row, pays }] : [];
  }).slice(0, MOST), [usual, byId, priceMap, discount]);
  if (!items.length) return null;
  return (
    <section aria-labelledby="kt-usual" className={css.box}>
      <div className={css.head}>
        <h2 id="kt-usual" className={css.title}>מה שאתם קונים בדרך כלל</h2>
        {items.length > 1 && <All items={items} />}
      </div>
      <ul className={css.row}>{items.map((x) => <One key={x.id} x={x} />)}</ul>
    </section>
  );
}

function All({ items }: { items: Item[] }) {
  const cart = useCart();
  const left = items.filter((x) => (cart[x.id]?.qty ?? 0) < x.last).length;
  return <button type="button" disabled={!left} onClick={() => items.forEach(put)} className={css.all}>{left ? (items.length === 2 ? "הוספת שני המוצרים" : `הוספת כל ${num(items.length)} המוצרים`) : "✓ הכול בעגלה"}</button>;
}

function One({ x }: { x: Item }) {
  const have = useCartQty(x.id), inside = have >= x.last;
  return (
    <li data-usual={x.id} className={css.one}>
      <span className={css.photo}><ProductImage pictureLink={x.row.picture_link} name={x.row.name} rotation={x.row.rotation_override ?? 0} placeholderStyle={{ background: "none" }} /></span>
      <span id={`kt-usual-${x.id}`} className={css.name}>{x.row.name}</span>
      <span className={css.price}>{ils(x.pays)}</span>
      <button type="button" disabled={inside} onClick={() => put(x)} aria-describedby={`kt-usual-${x.id}`} className={css.add}>
        {inside ? `✓ בעגלה (${num(have)})` : `כמו בפעם הקודמת (${num(x.last)})`}
      </button>
    </li>
  );
}
