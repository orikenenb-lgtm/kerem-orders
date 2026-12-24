/**
 * A list that stays on the screen while it is read again behind it.
 *
 * After a small change the whole list is read again, but nobody waits for it. So
 * several reads may be on their way at once, and the next change is confirmed
 * before they come back. The newest read counts. A change that the server has
 * confirmed, and that a read may not know yet because it began earlier, is put on
 * top of it: what was saved never leaves the screen again, and an older number
 * never replaces a newer one.
 */
export class FreshList<T> {
  private begun = 0;
  private shown = 0;
  private own: { after: number; change: (rows: T[]) => T[] }[] = [];

  /** Call before a read and hand the number to take(). */
  begin(): number { return ++this.begun; }
  /** The rows to show, or null when a later read is already on the screen. */
  take(no: number, rows: T[]): T[] | null {
    if (no < this.shown) return null;
    this.shown = no;
    this.own = this.own.filter((o) => o.after >= no);
    return this.own.reduce((all, o) => o.change(all), rows);
  }
  /** Is this the last read that was begun? Then nothing is on its way any more. */
  isLast(no: number): boolean { return no === this.begun; }
  /** The server confirmed a change. The caller shows it at once, with the same function. */
  confirm(change: (rows: T[]) => T[]): void { this.own.push({ after: this.begun, change }); }
}
