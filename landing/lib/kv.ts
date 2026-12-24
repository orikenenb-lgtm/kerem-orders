// A small memory on the phone, for data too big for localStorage: the catalogue
// and the last lists (IndexedDB `kt-rocket`, one table of key and value).
//
// It is only ever a shortcut. Blocked (private window), full, broken, or slower
// than 1.5 seconds (Safari sometimes never answers) = as if nothing was there.
// No function here throws.

const NAME = "kt-rocket";
const STORE = "kv";
const PATIENCE_MS = 1500;
/** In localStorage since the first write. Without it there is nothing to read,
 *  and a first visit is spared the wait for a new, empty database (0.15 s on a
 *  slow phone). localStorage blocked: look anyway. */
const USED_KEY = "kt_kv_used";
const neverUsed = () => { try { return window.localStorage.getItem(USED_KEY) === null; } catch { return false; } };

let opening: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  return (opening ??= new Promise((ok) => {
    const none = () => { opening = null; ok(null); };
    try {
      const r = window.indexedDB.open(NAME, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
      r.onerror = none;
      r.onsuccess = () => {
        const db = r.result;
        // The browser may close it (iOS does, in the background), and a newer
        // build may want to change it. The next use opens it again.
        db.onclose = () => { opening = null; };
        db.onversionchange = () => { opening = null; db.close(); };
        ok(db);
      };
    } catch { none(); }
  }));
}

const orGiveUp = <T>(p: Promise<T>, fallback: T): Promise<T> =>
  Promise.race([p, new Promise<T>((ok) => { setTimeout(() => ok(fallback), PATIENCE_MS); })]);

/** One transaction. null = it did not work; whatever it was, nothing was changed. */
async function inOne<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => () => T): Promise<{ value: T } | null> {
  const db = await open();
  if (!db) return null;
  try {
    const t = db.transaction(STORE, mode);
    return await new Promise((ok) => {
      const value = work(t.objectStore(STORE));
      t.oncomplete = () => ok({ value: value() });
      t.onerror = t.onabort = () => ok(null);
    });
  } catch {
    opening = null; // the connection is dead: open a new one next time
    return null;
  }
}

/** The values of these keys, read together. undefined = not there. */
export async function kvGet(keys: string[]): Promise<unknown[]> {
  if (neverUsed()) return keys.map(() => undefined);
  const read = async () => (await inOne("readonly", (s) => {
    const rs = keys.map((k) => s.get(k));
    return () => rs.map((r) => r.result as unknown);
  }))?.value;
  // Once more after a dead connection, which is noticed only when it is used.
  const got = await orGiveUp(read().then((v) => v ?? read()), undefined);
  return got ?? keys.map(() => undefined);
}

/** Writes them together: all or nothing. */
export async function kvPut(entries: [key: string, value: unknown][]): Promise<boolean> {
  try { window.localStorage.setItem(USED_KEY, "1"); } catch { /* full: every visit is a first one */ }
  const write = () => inOne("readwrite", (s) => {
    for (const [k, v] of entries) s.put(v, k);
    return () => true;
  });
  return !!((await write()) ?? (await write()));
}

/** Deletes every key that matches. Waits as long as it takes: it is how the
 *  data of someone who signed out disappears. */
export async function kvDrop(match: (key: string) => boolean): Promise<void> {
  const drop = () => inOne("readwrite", (s) => {
    const r = s.getAllKeys();
    r.onsuccess = () => { for (const k of r.result) if (typeof k !== "string" || match(k)) s.delete(k); };
    return () => true;
  });
  if (!(await drop())) await drop();
}
