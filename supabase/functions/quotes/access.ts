// quotes/access.ts — which permission each edge action needs. The answer itself
// always comes from the database: quote_can_for(<user of the JWT>, <action>).
// No imports, so landing/tests/quotesEngine.test.mjs can test it in node.

export type QuotePermission = 'view' | 'approve'

const USER_ACTIONS: Record<string, QuotePermission> = {
  status: 'view',
  details: 'view',
  refresh_list: 'view',
  send: 'approve',
  resolve: 'approve',
}

const CRON_ACTIONS = ['sync_list', 'run_due', 'audit']

/** The permission a signed-in user needs, or null when the action is not a user action. */
export function requiredPermission(action: unknown): QuotePermission | null {
  return typeof action === 'string' && Object.hasOwn(USER_ACTIONS, action) ? USER_ACTIONS[action] : null
}

/** The cron secret opens these actions and nothing else. */
export function cronMayRun(action: unknown): boolean {
  return typeof action === 'string' && CRON_ACTIONS.includes(action)
}

/** Only a clean literal true from the database is a yes. An error, null or 'true' is a no. */
export function granted(answer: { data?: unknown; error?: unknown } | null | undefined): boolean {
  return !!answer && !answer.error && answer.data === true
}
