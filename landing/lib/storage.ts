import { supabase, watchedFetch } from "./supabaseClient";
import { SUPABASE_KEY, SUPABASE_URL } from "./supabaseUrl";

/**
 * supabase.storage.from(bucket) with the code loaded only now: one screen
 * uploads photos, and it was in the first load of every page (ff_slim_client).
 * The requests are the same ones, with the token the user has at this moment.
 *
 * Rejects when the code cannot be loaded (no network, or a deploy removed the
 * file), so call it inside the same try as the upload.
 */
export async function storageFrom(bucket: string) {
  // The full path, because the package's plain name is the stub.
  const { StorageClient } = await import("@supabase/storage-js/dist/index.mjs");
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token ?? SUPABASE_KEY;
  return new StorageClient(`${SUPABASE_URL}/storage/v1`, { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` }, watchedFetch).from(bucket);
}
