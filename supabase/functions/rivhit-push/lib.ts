// rivhit-push/lib.ts — which customer card belongs to an account or a new customer, and the words of the mails. Pure.

export type CardRow = { rivhit_id: number; name: string | null; phone: string | null; email: string | null; vat_number: string | null; agent_id?: number | null; city?: string | null }
export type Person = { business_name: string | null; full_name: string | null; phone: string | null; email: string | null; vat_number: string | null }
/** Typed by a manager. The database cleaned it: every field is there, the name is not empty. */
export type NewCustomer = { name: string; phone: string; city: string; vat_number: string }

const digits = (s: unknown) => String(s ?? '').replace(/\D/g, '')
export const validVat = (s: unknown) => { const d = digits(s); return d.length >= 8 && d.length <= 9 && !/^0+$/.test(d) ? d : '' }
/** \b knows no Hebrew letters, so "בעמ" is taken out between spaces. */
export const cardName = (s: unknown) =>
  ` ${String(s ?? '').replace(/["'׳״`‘’“”.,()\-_/\\[\]]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()} `
    .replace(/ (?:חבעמ|בעמ|בע מ|עוסק מורשה|ltd|inc)(?= )/g, '').replace(/\s+/g, ' ').trim()
const mailOf = (s: unknown) => String(s ?? '').toLowerCase().trim()
/** Rivhit keeps a VAT number as a number, so a zero in front is gone when it comes back. */
const vatKey = (s: unknown) => { const d = digits(s).replace(/^0+/, ''); return d.length >= 5 && d.length <= 9 ? d : '' }
/** The last 9 digits, so 972- and 0- are the same. '' = too short to know anybody by. */
const telKey = (s: unknown) => { const d = digits(s); return d.length >= 9 ? d.slice(-9) : '' }
/** Also for a name that is nothing but בע"מ: something has to be left to know him by. */
const nameKey = (s: unknown) => cardName(s) || String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase()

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
  return (vat ? by('vat', (c) => vatKey(c.vat_number) === vatKey(vat)) : null)
    ?? (phone.length >= 9 ? by('phone', (c) => digits(c.phone).endsWith(phone.slice(-9))) : null)
    ?? (mail ? by('email', (c) => mailOf(c.email) === mail) : null)
    ?? named()
}

/** VAT number, then phone, then name. The same name or phone with another VAT number, or the same name with another phone, is
 *  somebody else: the order would go on a stranger's card. The card we opened ourselves carries what was typed, so it always fits. */
export function matchNew(who: NewCustomer, list: readonly CardRow[]): { row: CardRow; how: 'vat' | 'phone' | 'name' } | null {
  const vat = validVat(who.vat_number) ? vatKey(who.vat_number) : '', tel = telKey(who.phone), name = nameKey(who.name)
  const other = (a: string, b: string) => !!a && !!b && a !== b
  const by = (how: 'vat' | 'phone' | 'name', ok: (c: CardRow) => boolean) => { const row = list.find(ok); return row ? { row, how } : null }
  // A long name may have been cut by Rivhit.
  const named = (c: CardRow) => { const n = nameKey(c.name); return !!n && (n === name || (n.length >= 20 && name.startsWith(n))) }
  return (vat ? by('vat', (c) => vatKey(c.vat_number) === vat) : null)
    ?? (tel ? by('phone', (c) => telKey(c.phone) === tel && !other(vat, vatKey(c.vat_number))) : null)
    ?? by('name', (c) => named(c) && !other(vat, vatKey(c.vat_number)) && !other(tel, telKey(c.phone)))
}

/** Who a card is asked for. Two orders that share one of these may be for the same customer, so the second waits for the first. */
export function cardKeys(who: Person | NewCustomer): string[] {
  const p = who as Partial<Person & NewCustomer>
  const keys = [
    ['vat', validVat(p.vat_number) ? vatKey(p.vat_number) : ''], ['tel', telKey(p.phone)], ['mail', mailOf(p.email)],
    ...[p.name, p.business_name, p.full_name].map((n) => ['name', nameKey(n)]),
  ]
  return [...new Set(keys.filter(([, v]) => v).map(([k, v]) => `${k}:${v}`))]
}

const money = (n: unknown) => `₪${Number(n || 0).toFixed(2)}`
type Head = { business_name?: string | null; customer_name?: string | null; contact_name?: string | null; contact_phone?: string | null; contact_email?: string | null; note?: string | null; total: number | string }

/** `late`: he has heard of this order already. */
export function orderMail(o: Head, items: readonly { name: string | null; quantity: number; price: number | string }[], r: { outcome: string; doc_id?: number; error?: string }, late: boolean): { subject: string; text: string } {
  const who = o.customer_name || o.business_name || o.contact_name || 'לקוח'
  const state = r.outcome === 'approval' ? '🕓 מחכה לאישור שלכם. היא תיכנס לרווחית רק אחרי שתאשרו אותה בדף הניהול.'
    : r.doc_id ? `✅ נקלטה ברווחית, הצעת מחיר ${r.doc_id}`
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

export type Alert = { id: number; kind: 'down' | 'back'; since: string; until?: string; orders?: number; waiting?: number; look?: number }
const when = (iso: string) => new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
const count = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`)

/** Rivhit went away, or is back. */
export function alertMail(a: Alert): { subject: string; text: string } {
  if (a.kind === 'down') {
    return {
      subject: '⚠️ רווחית לא עונה — האתר ממשיך לעבוד',
      text: [`רווחית לא עונה מאז ${when(a.since)}.`, 'אפשר להמשיך להזמין באתר כרגיל. ההזמנות נשמרות וייכנסו לרווחית לבד כשהיא תחזור.', 'אין צורך להקליד שום הזמנה שוב. נשלח הודעה כשרווחית תחזור.'].join('\n'),
    }
  }
  const n = a.orders ?? 0
  return {
    subject: `✅ רווחית חזרה לעבוד — ${n ? count(n, 'הזמנה אחת נכנסה', 'הזמנות נכנסו') : a.waiting ? 'ההזמנות בדרך' : 'לא חיכו הזמנות'}`,
    text: [
      `רווחית לא ענתה מאז ${when(a.since)}, וחזרה לעבוד${a.until ? ` ב־${when(a.until)}` : ''}.`,
      n ? `${count(n, 'הזמנה אחת שחיכתה נכנסה', 'הזמנות שחיכו נכנסו')} לרווחית.` : a.waiting || a.look ? 'עוד לא נכנסו הזמנות שחיכו.' : 'לא היו הזמנות שחיכו.',
      ...(a.waiting ? [`${count(a.waiting, 'הזמנה אחת עדיין מחכה ותיכנס', 'הזמנות עדיין מחכות וייכנסו')} לבד.`] : []),
      ...(a.look ? [`⚠️ ${count(a.look, 'הזמנה אחת צריכה', 'הזמנות צריכות')} בדיקה בדף הניהול.`] : []),
    ].join('\n'),
  }
}
