// inventory-sync/access.ts — which staff level may run which action.
// Mirrors public.inv_can() in supabase/2026-11-staff-access.sql. No imports,
// so landing/tests/inventorySync.test.mjs can test it in node.

const MANAGERS = ['owner', 'manager_full', 'manager']
/** Mirrors public.inv_can() in the migration. Unknown actions fall through to
 *  INV_BAD_REQUEST below, so they need only the weakest level here. */
export function allowed(level: string, action: string): boolean {
  if (action === 'capture_baseline') return [...MANAGERS, 'count_approve', 'count_only'].includes(level)
  if (action === 'sync_count') return [...MANAGERS, 'count_approve'].includes(level)
  if (action === 'apply_item_edit') return MANAGERS.includes(level)
  return [...MANAGERS, 'count_approve', 'count_only', 'viewer'].includes(level)
}
