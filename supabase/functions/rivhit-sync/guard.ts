// rivhit-sync/guard.ts — is the list that Rivhit gave a whole one?
//
// The sync takes off the site whatever Rivhit did not name. After an outage Rivhit may answer with a part of its list (an old copy,
// tables that are still being filled), and 15 minutes later the shop would be nearly empty and the customer cards closed. A product
// that a person moves to "ניגמרים" stays in Rivhit's list under its new group. So one that is not in the list at all is rare, and
// many of them at once mean that the list is not whole. Then nothing is written until a manager says that he looked in Rivhit.
//
// Pure. landing/tests/rivhitSync.test.mjs.

/** At the start of the error in rivhit_sync_runs; the management screen knows it by this. */
export const SHORT_LIST = 'SHORT_LIST'

/**
 * `had`: the Rivhit numbers of what the site shows now. `got`: every number in Rivhit's answer, sold or not.
 * `kept`: those of the answer that stay on the site. null = the list can be believed.
 */
export function shortList(what: 'מוצרים' | 'לקוחות', had: readonly number[], got: ReadonlySet<number>, kept: ReadonlySet<number>): string | null {
  const gone = had.filter((id) => !got.has(id)).length
  const left = had.filter((id) => kept.has(id)).length
  // A few are deleted by hand now and then. Half of a shop that leaves at once is no work of a hand, whatever the reason.
  if (gone <= Math.max(20, had.length * 0.1) && (had.length < 50 || left >= had.length / 2)) return null
  return `${SHORT_LIST}: רווחית החזירה רשימה חלקית: היו באתר ${had.length} ${what}, ורק ${left} מהם ברשימה. לא שונה כלום.`
}
