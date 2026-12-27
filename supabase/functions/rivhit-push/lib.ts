// rivhit-push/lib.ts — which customer card belongs to an account, and the words of the mail. Pure.

export type CardRow = { rivhit_id: number; name: string | null; phone: string | null; email: string | null; vat_number: string | null; agent_id?: number | null }
export type Person = { business_name: string | null; full_name: string | null; phone: string | null; email: string | null; vat_number: string | null }

const digits = (s: unknown) => String(s ?? '').replace(/\D/g, '')
export const validVat = (s: unknown) => { const d = digits(s); return d.length >= 8 && d.length <= 9 && !/^0+$/.test(d) ? d : '' }
/** \b knows no Hebrew letters, so "בעמ" is taken out between spaces. */
export const cardName = (s: unknown) =>
  ` ${String(s ?? '').replace(/["'׳״`‘’“”.,()\-_/\\[\]]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()} `
    .replace(/ (?:חבעמ|בעמ|בע מ|עוסק מורשה|ltd|inc)(?= )/g, '').replace(/\s+/g, ' ').trim()
const mailOf = (s: unknown) => String(s ?? '').toLowerCase().trim()

/** VAT number, then phone, mail and name. */
export function matchCard(who: Person, list: readonly CardRow[]): { row: CardRow; how: 'vat' | 'phone' | 'email' | 'name' } | null {
  const vat = validVat(who.vat_number), phone = digits(who.phone), mail = mailOf(who.email)
  const by = (how: 'vat' | 'phone' | 'email' | 'name', ok: (c: CardRow) => boolean) => { const row = list.find(ok); return row ? { row, how } : null }
  const named = () => {
    for (const s of [who.business_name, who.full_name]) {
      const n = cardName(s)
      const hit = n.length < 4 ? null : by('name', (c) => cardName(c.name) === n)
      if (hit) return hit
    }
    return null
  }
  return (vat ? by('vat', (c) => validVat(c.vat_number) === vat) : null)
    ?? (phone.length >= 9 ? by('phone', (c) => digits(c.phone).endsWith(phone.slice(-9))) : null)
    ?? (mail ? by('email', (c) => mailOf(c.email) === mail) : null)
    ?? named()
}

const money = (n: unknown) => `₪${Number(n || 0).toFixed(2)}`
type Head = { business_name?: string | null; customer_name?: string | null; contact_name?: string | null; contact_phone?: string | null; contact_email?: string | null; note?: string | null; total: number | string }

/** `late`: he has heard of this order already. */
export function orderMail(o: Head, items: readonly { name: string | null; quantity: number; price: number | string }[], r: { outcome: string; doc_id?: number; error?: string }, late: boolean): { subject: string; text: string } {
  const who = o.customer_name || o.business_name || o.contact_name || 'לקוח'
  const state = r.doc_id ? `✅ נקלטה ברווחית, הצעת מחיר ${r.doc_id}`
    : r.outcome === 'refused' || r.outcome === 'stuck' ? `⚠️ צריך לבדוק: ${r.error ?? 'רווחית לא קיבלה את ההזמנה'}`
    : '⏳ ההזמנה שמורה באתר ותיכנס לרווחית לבד. אין צורך להקליד אותה שוב.'
  if (late) return { subject: `${r.doc_id ? '✅ נכנסה לרווחית' : '⚠️ הזמנה שצריך לבדוק'} — ${who} — ${money(o.total)}`, text: state }
  return {
    subject: `🧸 הזמנה חדשה — ${who} — ${money(o.total)}`,
    text: [
      `לקוח: ${who}`,
      `איש קשר: ${o.contact_name || '—'} | טלפון: ${o.contact_phone || '—'} | אימייל: ${o.contact_email || '—'}`,
      '', ...items.map((it) => `• ${it.name ?? ''} × ${it.quantity} — ${money(Number(it.price) * Number(it.quantity))}`), '',
      `סה״כ: ${money(o.total)}`, ...(o.note ? [`הערה: ${o.note}`] : []), state, '',
      'לניהול: https://orikenenb-lgtm.github.io/kerem-orders/admin/',
    ].join('\n'),
  }
}
