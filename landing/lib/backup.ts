// "הורדת גיבוי לאקסל", the reading part: everything the file holds, from our own
// database and never from Rivhit, so it works while Rivhit is down.
//
// All or nothing. A backup that lacks a part nobody was told about is worse than
// no backup, so whatever cannot be read, or does not add up to the number of rows
// that the database says it has, ends in a BackupError and there is no file.
//
// No React and no exceljs here (lib/backupExcel.ts makes the file).
// Unit-tested in tests/backup.test.mjs.

export type Row = Record<string, unknown>;
type Answer = { data: unknown; error: { message?: string } | null; count?: number | null };
interface Query extends PromiseLike<Answer> {
  is(column: string, value: null): Query;
  eq(column: string, value: unknown): Query;
  gt(column: string, value: unknown): Query;
  order(column: string, options?: { ascending?: boolean }): Query;
  limit(n: number): Query;
  abortSignal(signal: AbortSignal): Query;
}
/** The part of the Supabase client that is used here. */
export type BackupDb = {
  from(table: string): { select(columns: string, options?: { count: "exact" }): unknown };
  rpc(name: string, args?: Record<string, unknown>): unknown;
};

export type Backup = {
  at: Date;
  /** When prices, stock and customers last came from Rivhit. null = not known. */
  syncedAt: string | null;
  orders: Row[];
  orderLines: Row[];
  customers: Row[];
  products: Row[];
  /** Product id → the price the site shows instead of the one of Rivhit. */
  sitePrices: Map<string, number>;
  quotes: Row[];
  quoteLines: Row[];
};

/** `what` is a Hebrew noun that fits after "לקרוא את". */
export class BackupError extends Error {
  what: string;
  constructor(what: string, reason: string) {
    super(`${what}: ${reason}`);
    this.what = what;
  }
}

const PAGE = 1000; // more than that the API does not give in one answer
const QUOTES = 100; // the same for quotes_search
const PATIENCE_MS = 30_000;

async function ask(what: string, make: () => unknown): Promise<{ data: unknown; count: number | null }> {
  let why = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), PATIENCE_MS);
    try {
      const { data, error, count } = await (make() as Query).abortSignal(limit.signal);
      if (!error) return { data, count: count ?? null };
      why = error.message || "error";
    } catch (e) {
      why = e instanceof Error ? e.message : String(e);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new BackupError(what, why);
}

/** A whole table, 1000 rows at a time, each page after the last id of the one before: a row that is added meanwhile moves nothing. */
async function table(db: BackupDb, what: string, name: string, columns: string, only: (q: Query) => Query = (q) => q): Promise<Row[]> {
  const rows: Row[] = [];
  let total: number | null = null;
  for (;;) {
    const last = rows.at(-1)?.id;
    const { data, count } = await ask(what, () => {
      const q = only(db.from(name).select(columns, last === undefined ? { count: "exact" } : undefined) as Query).order("id").limit(PAGE);
      return last === undefined ? q : q.gt("id", last);
    });
    if (!Array.isArray(data)) throw new BackupError(what, "not a list");
    if (last === undefined) total = count;
    rows.push(...(data as Row[]));
    // Not "a page that is not full": the server may give fewer than were asked for.
    if (!data.length || (total !== null && rows.length >= total)) break;
  }
  if (total === null || rows.length < total) throw new BackupError(what, `${rows.length} of ${total}`);
  return rows;
}

/** Up to `n` at a time, the answers in the order of the items. */
async function each<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length && !failed) {
      const at = next++;
      try { out[at] = await fn(items[at]); } catch (e) { failed = true; throw e; }
    }
  }));
  return out;
}

/** Every quote. Its table is closed; quotes_search gives 100 at a time by offset, newest first. */
async function allQuotes(db: BackupDb): Promise<Row[]> {
  const what = "הצעות המחיר";
  const page = async (offset: number) => {
    const { data } = await ask(what, () => db.rpc("quotes_search", { p_q: null, p_from: null, p_to: null, p_filter: "all", p_limit: QUOTES, p_offset: offset }));
    if (!Array.isArray(data)) throw new BackupError(what, "not a list");
    return data as Row[];
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const found = new Map<unknown, Row>();
    let whole = true;
    let before: Row | undefined;
    for (let offset = 0, end = false; !end && whole;) {
      // Each page begins with the last quote of the one before. If it is not there, the list moved up and one was skipped.
      const pages = await each([0, 1, 2, 3].map((i) => offset + i * (QUOTES - 1)), 4, page);
      for (const rows of pages) {
        if (before && !rows.some((r) => r.number === before!.number)) { whole = false; break; }
        for (const r of rows) found.set(r.number, r);
        before = rows.at(-1);
        if (rows.length < QUOTES) { end = true; break; }
      }
      offset += 4 * (QUOTES - 1);
    }
    if (whole) return [...found.values()];
  }
  throw new BackupError(what, "the list changed while it was read");
}

/** The lines that are in our database. A quote that nobody opened on the site has its lines only in Rivhit. */
async function linesOf(db: BackupDb, quotes: Row[]): Promise<Row[]> {
  const what = "השורות של הצעות המחיר";
  const lists = await each(quotes.filter((q) => q.line_count !== null && q.line_count !== undefined), 6, async (q) => {
    const { data } = await ask(what, () => db.rpc("quote_get", { p_number: q.number }));
    const lines = (data as { lines?: unknown } | null)?.lines;
    if (!Array.isArray(lines)) throw new BackupError(what, `quote ${q.number}`);
    return (lines as Row[]).map((l): Row => ({ ...l, number: q.number, customer_name: q.customer_name }));
  });
  return lists.flat();
}

export async function readBackup(db: BackupDb, say: (doing: string) => void = () => {}): Promise<Backup> {
  const at = new Date();
  // The database shows everybody only what is his. Whoever is no manager any
  // more would get his own two orders, and a file that looks whole.
  const { data: manager } = await ask("ההרשאה שלכם", () => db.rpc("is_manager"));
  if (manager !== true) throw new BackupError("ההרשאה שלכם", "not a manager");

  say("קורא הזמנות…");
  const orders = await table(db, "ההזמנות", "orders", "*");
  const known = new Set(orders.map((o) => o.id));
  // A line of an order that came in since then belongs to the next backup.
  const orderLines = (await table(db, "השורות של ההזמנות", "order_items", "*")).filter((l) => known.has(l.order_id));
  say("קורא לקוחות…");
  const customers = await table(db, "הלקוחות", "customers", "*");
  say("קורא מוצרים…");
  const products = await table(db, "המוצרים", "products",
    "id,rivhit_id,name,sku,barcode,category,price,stock_quantity,is_active,carton_qty,min_order_qty,order_step");
  const prices = await table(db, "המחירים", "price_overrides", "id,product_id,price", (q) => q.is("user_id", null));
  say("קורא הצעות מחיר…");
  const quotes = await allQuotes(db);
  const quoteLines = await linesOf(db, quotes);

  // Only a remark in the file, so it is no reason to have no file: "not known" is said there.
  const syncedAt = await ask("העדכון האחרון", () => (db.from("rivhit_sync_runs").select("finished_at") as Query)
    .eq("status", "done").order("created_at", { ascending: false }).limit(1))
    .then(({ data }) => ((data as Row[] | null)?.[0]?.finished_at as string | undefined) ?? null, () => null);

  return {
    at, syncedAt, orders, orderLines, customers, products, quotes, quoteLines,
    sitePrices: new Map(prices.map((p) => [String(p.product_id), Number(p.price)])),
  };
}
