// What the customer of this order bought before, product by product (supabase/2026-12-last-bought.sql). Asked once for each
// customer. A card listens to its own product only, so hundreds of them are not drawn again when the answer comes.
// Loaded only for managers (app/catalog/managerKit.ts).

import { useSyncExternalStore } from "react";
import { bookDay, qty } from "./collect";
import { getOrderFor, onOrder } from "./orderFor";
import { supabase } from "./supabaseClient";
import { ils } from "./ui";

/** "invoice" = bought. The other two were ordered, and are no invoice yet. */
export type Time = [kind: "invoice" | "quote" | "order", day: string, quantity: number, price: number];
type Answer = { as_of: string | null; complete: boolean; products: Record<string, Time[]> };
export type Buyer = { customer: number; name: string; kind: Time[0]; day: string; quantity: number; price: number };

/** nobody: no customer was chosen. never: all his invoices were read and it is in none. unknown: they were not all read. */
export type Before = Time[] | "nobody" | "wait" | "failed" | "never" | "unknown";

/** An order that was sent a while ago has to be in it. */
const KEEP_MS = 5 * 60_000;
let who = 0, at = 0, answer: Answer | "wait" | "failed" = "wait";
const listeners = new Set<() => void>();
const ring = () => { for (const f of [...listeners]) f(); };

function ask(customer: number): void {
  if (customer !== who) answer = "wait";
  who = customer; at = Date.now();
  void Promise.resolve(supabase.rpc("bought_before", { p_customer: customer })).then(({ data, error }) => (error || !data?.products ? null : (data as Answer)), () => null).then((got) => {
    if (who !== customer) return;
    // What was on the screen stays there when the same question gets no answer the next time.
    if (got) answer = got; else if (typeof answer === "string") answer = "failed";
    ring();
  });
}
export const askAgain = (): void => { if (who) { answer = "wait"; ask(who); ring(); } };
/** Who the order is for now; asks when it is somebody else, or when the answer is old. */
function follow(): void {
  const customer = getOrderFor()?.rivhit_id ?? 0;
  if (!customer) { who = 0; return; }
  if (customer !== who || Date.now() - at > KEEP_MS) ask(customer);
}
const subscribe = (f: () => void) => {
  listeners.add(f);
  if (listeners.size === 1) off = onOrder(() => { follow(); ring(); });
  follow();
  return () => { listeners.delete(f); if (!listeners.size) { off?.(); off = null; } };
};
let off: (() => void) | null = null;

function beforeOf(product: string): Before {
  const f = getOrderFor();
  if (!f) return "nobody";
  if (f.added) return "never"; // he has no card yet
  if (who !== f.rivhit_id || answer === "wait") return "wait";
  if (answer === "failed") return "failed";
  return answer.products[product] ?? (answer.complete ? "never" : "unknown");
}
export const useBefore = (product: string): Before => useSyncExternalStore(subscribe, () => beforeOf(product), () => "nobody");

/** All that he bought before, for whoever looks at many products at once (SayOrder.tsx). null = nobody was chosen, or not known now. */
export const useBought = (): Answer["products"] | null => useSyncExternalStore(subscribe, () => { const f = getOrderFor(); return f && !f.added && who === f.rivhit_id && typeof answer !== "string" ? answer.products : null; }, () => null);

/** Everybody who bought this product. null = no answer. */
export async function whoBought(product: string): Promise<Buyer[] | null> {
  const { data, error } = await supabase.rpc("bought_by", { p_product: product });
  return error || !Array.isArray(data) ? null : (data as Buyer[]);
}

export const verb = (kind: Time[0]): string => (kind === "invoice" ? "קנה" : "הזמין");
/** "12 יח׳ · ₪20.00" */
export const many = (quantity: number, price: number): string => `${qty(quantity)} יח׳ · ${ils(price)}`;
/** "25.12.26": on a card of a narrow phone the whole year has no room. */
export const shortDay = (iso: string): string => bookDay(iso).replace(/\.20(\d\d)$/, ".$1");
