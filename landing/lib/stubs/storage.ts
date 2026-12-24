// Stands in for @supabase/storage-js in the build (next.config.ts, ff_slim_client).
// Only the photo upload of the stock count needs the real one: lib/storage.ts
// loads it when somebody uploads.
export class StorageClient {
  from(): never { throw new Error("supabase.storage is not part of this build: use storageFrom() of lib/storage.ts"); }
}
/** supabase-js exports it again; nothing here ever throws it. */
export class StorageApiError extends Error {}
