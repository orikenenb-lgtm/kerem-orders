/**
 * A notice that comes with a later answer pushes everything under it down, just when a finger is on its way there.
 * So its place is kept from the start if it was here the last time. Only the place: what it says waits for the answer.
 */
export function keptPlace(name: string, first: boolean) {
  const key = `kt_place:${name}`;
  return {
    /** `first` when this phone does not know yet. */
    was(): boolean { try { return (window.localStorage.getItem(key) ?? (first ? "1" : "0")) === "1"; } catch { return first; } },
    note(here: boolean): void { try { window.localStorage.setItem(key, here ? "1" : "0"); } catch { /* storage blocked */ } },
  };
}
