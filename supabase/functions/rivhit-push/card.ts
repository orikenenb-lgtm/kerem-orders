// rivhit-push/card.ts — the customer card an order goes on, when the order names none.
//
// Two kinds of orders come here: of an account that has no card yet, and of a new
// customer whose details a manager typed (new_customer). The harm is a second card
// for the same customer. Rivhit can make a card and still answer with an error, so:
//   C1  Nothing is opened before the cards were read from Rivhit itself, just now,
//       and he is not among them. Rivhit does not answer: the order waits, and
//       nothing was asked for that could be half done.
//   C2  The time is saved before the card is asked for (customer_at), with who it
//       is for. From then on it may be there, also after a crash.
//   C3  Then no second one for him, from this order or another, before the cards
//       were read again at least 10 minutes later: a slow one may still arrive.
//       The database decides that, one order at a time (orders_card_begin).
//   C4  Only an answer that Rivhit wrote itself is a refusal. Then nothing was made.
//
// Pure logic: Rivhit and the database are injected. landing/tests/ordersPush.test.mjs.

import type { RivhitResult } from '../quotes/engine.ts'
import type { BeginCard, Card, OrderRow } from './engine.ts'
import { type CardRow, type Person, cardKeys, matchCard, matchNew, validVat } from './lib.ts'

export type CardDeps = {
  account(userId: string | null): Promise<(Person & { rivhit_customer_id: number | null }) | null>
  agentOf(card: number): Promise<number>
  /** The cards as the last sync left them. null = could not read. */
  stored(): Promise<CardRow[] | null>
  /** The cards from Rivhit, now. */
  live(): Promise<RivhitResult<CardRow[]>>
  customerNew(body: Record<string, unknown>): Promise<RivhitResult<{ customer_id?: unknown } | null>>
  /** Remembers a card that the sync has not brought yet. Must not throw: the card is there, whatever becomes of this. */
  learn(card: CardRow): Promise<void>
  link(userId: string | null, card: number): Promise<void>
  now(): Date
}

const NO_ANSWER = 'רווחית לא עונה כרגע'
const UNCLEAR = 'רווחית לא אישרה שנפתח כרטיס ללקוח. בודקים אם הוא נפתח, לפני שמנסים שוב'

export async function findCard(deps: CardDeps, o: Pick<OrderRow, 'user_id' | 'new_customer'>, begin: BeginCard): Promise<Card & { how?: string }> {
  const fresh = o.new_customer ?? null
  const who = fresh ? null : await deps.account(o.user_id)
  if (!fresh && !who) return { kind: 'refused', why: 'לא נמצא חשבון הלקוח' }
  if (who?.rivhit_customer_id) return { kind: 'ok', id: who.rivhit_customer_id, agent_id: await deps.agentOf(who.rivhit_customer_id), how: 'linked' }

  const match = (list: readonly CardRow[]) => (fresh ? matchNew(fresh, list) : matchCard(who!, list))
  const is = async (card: CardRow, how: string): Promise<Card & { how: string }> => {
    if (!fresh) await deps.link(o.user_id, card.rivhit_id)
    return { kind: 'ok', id: card.rivhit_id, agent_id: card.agent_id, how }
  }
  const stored = await deps.stored()
  if (!stored) return { kind: 'wait', why: 'לא הצלחנו לקרוא את רשימת הלקוחות', down: true }
  const known = match(stored)
  if (known) return is(known.row, known.how)

  // C1. An empty list is no answer: it would allow a new card for everybody.
  const readAt = deps.now().toISOString()
  const live = await deps.live()
  if (live.kind !== 'ok' || !live.data.length) return { kind: 'wait', why: NO_ANSWER, down: true }
  const there = match(live.data)
  if (there) {
    await deps.learn(there.row)
    return is(there.row, there.how)
  }

  // C2, C3
  const go = await begin([...cardKeys(fresh ?? who!), ...(fresh ? [] : [`user:${o.user_id}`])], readAt)
  if (go === 'lost') return { kind: 'wait', why: 'ההזמנה כבר בטיפול' }
  if (go === 'wait') return { kind: 'wait', why: UNCLEAR }

  const biz = String(who?.business_name ?? '').trim(), full = String(who?.full_name ?? '').trim()
  const p = fresh ?? who!
  const vat = validVat(p.vat_number), phone = String(p.phone ?? ''), email = String(who?.email ?? '')
  const typed = String(fresh?.vat_number ?? '').trim()
  const last = fresh ? fresh.name : biz || full || email || 'לקוח אתר'
  const r = await deps.customerNew({
    last_name: last, first_name: biz && full ? full : '', address: '', city: fresh?.city ?? '', phone, email,
    vat_number: vat ? Number(vat) : undefined,
    // A number that cannot be one is not lost: the office sees it on the card.
    comments: 'נוצר אוטומטית מאתר כרם טויס' + (typed && !vat ? `. מספר עוסק שהוקלד: ${typed}` : ''),
  })
  // A general error of its own, and then it does not answer either: that says nothing about this customer. His order waits.
  if (r.kind === 'refused' && !(r.sick && (await deps.live()).kind !== 'ok')) return { kind: 'refused', why: `רווחית לא פתחה כרטיס לקוח: ${r.message.slice(0, 120)}`, nothingMade: true }
  const id = r.kind === 'ok' ? Number(r.data?.customer_id) : 0
  if (!Number.isInteger(id) || id <= 0) return { kind: 'wait', why: UNCLEAR, down: r.kind !== 'ok' }
  const card: CardRow = { rivhit_id: id, name: fresh ? last : biz || full, phone, email: email.toLowerCase(), vat_number: vat, city: fresh?.city ?? '', agent_id: null }
  await deps.learn(card)
  return is(card, 'created')
}

/** Customer.List as the nightly sync reads it. null = not a list. */
export function cardRows(data: unknown): CardRow[] | null {
  const list = (data as { customer_list?: unknown } | null)?.customer_list
  if (!Array.isArray(list)) return null
  return (list as Record<string, unknown>[]).map((c) => ({
    rivhit_id: Number(c.customer_id), name: [c.first_name, c.last_name].filter(Boolean).join(' ').trim(), city: String(c.city ?? '').trim(),
    phone: String(c.phone ?? '').trim(), email: String(c.email ?? '').toLowerCase().trim(), vat_number: String(c.vat_number ?? '').replace(/\D/g, ''),
    agent_id: Number(c.agent_id) > 0 ? Number(c.agent_id) : null,
  })).filter((c) => c.rivhit_id > 0 && c.name)
}
