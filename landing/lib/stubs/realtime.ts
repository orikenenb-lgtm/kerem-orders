// Stands in for @supabase/realtime-js in the build (next.config.ts, ff_slim_client).
// The site opens no Realtime channel, but supabase-js builds this object anyway
// and hands it every new token, so both must keep working.
export class RealtimeClient {
  setAuth() { return Promise.resolve(); }
  channel(): never { throw new Error("Realtime is not part of this build (ff_slim_client)"); }
  getChannels() { return []; }
  removeChannel() { return Promise.resolve("ok"); }
  removeAllChannels() { return Promise.resolve([]); }
}
