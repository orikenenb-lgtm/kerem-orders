import { featureFlags } from "../../lib/featureFlags";
import { SUPABASE_KEY, SUPABASE_URL } from "../../lib/supabaseUrl";
import HtmlScript from "./HtmlScript";

const js = JSON.stringify;

// For /prices. Somebody who opens the link for the first time sees the products at
// once, but the prices waited until the code of the page had come, had started and
// had asked. So the page itself asks while the code is on its way, and
// lib/bootstrap.ts takes that answer instead of asking. Only on a phone that keeps
// nothing yet: otherwise the question names the version it has.
export default function EarlyPrices() {
  if (!featureFlags.ff_one_call || !featureFlags.ff_local_catalog) return null;
  return (
    <HtmlScript soon code={`try{if(!["kt_kv_used","kt_norpc"].some(k=>localStorage.getItem(k)))(window.ktPrices=fetch(${js(`${SUPABASE_URL}/rest/v1/rpc/catalog_public_snapshot`)},{method:"POST",headers:{apikey:${js(SUPABASE_KEY)},"Content-Type":"application/json"},body:'{"p_prices":true,"p_have":null}'})).catch(()=>{})}catch(e){}`} />
  );
}
