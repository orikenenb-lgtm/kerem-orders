// The personal link of a customer: /go/#<secret> (supabase/functions/customer-link, docs/orders/LINK.md).
//
// The secret stands behind the #, so no server, no log and no preview in WhatsApp ever gets it, and the page takes it out of the
// address at once. It is shown to the manager this once: the database knows only its hash.

import { getIdentity } from "./identity";
import { isPhoneLoginEmail } from "./phoneLogin";
import { supabase } from "./supabaseClient";
import { SUPABASE_REGION } from "./supabaseUrl";

const SECRET = /^#([A-Za-z0-9_-]{32})$/;
const PATH = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/go/`;

export const linkOf = (secret: string): string => `${window.location.origin}${PATH}#${secret}`;
/** What the manager sends. He reads it in WhatsApp before he does. */
export const linkText = (name: string, link: string): string =>
  `שלום ${name},\nזה הקישור האישי שלכם להזמנות מכרם טויס. נכנסים, בוחרים ושולחים, בלי סיסמה:\n${link}\nהקישור הוא רק שלכם. אל תעבירו אותו הלאה.`;

/** An account that was made for a link has no password, and an address that nobody types. */
export const isLinkEmail = (email: string | null | undefined): boolean => isPhoneLoginEmail(email) && /^link-/i.test(email!);

/** The secret of the address, which then has none any more. "" = there is none. */
export function takeSecret(): string {
  if (typeof window === "undefined" || `${window.location.pathname.replace(/\/$/, "")}/` !== PATH) return "";
  const secret = SECRET.exec(window.location.hash)?.[1] ?? "";
  cleanAddress();
  return secret;
}
/** Also what is no secret: it may be one that was cut off. Without a state of its own, or Next does not hear of the new address, and
 *  puts back the one that the page was loaded with. */
export function cleanAddress(): void {
  if (window.location.hash) window.history.replaceState(null, "", window.location.pathname + window.location.search);
}

/** in: he is signed in. gone: wrong, cancelled or closed. busy: too many tries. lost: nobody answered. other: somebody else is signed in here. */
export type Opened = "in" | "gone" | "busy" | "lost" | { other: string };
type Answer = { status?: string; name?: string; token_hash?: string; type?: "magiclink" };

/** `anyway`: he said that the one who is signed in on this device may be replaced. */
export async function openLink(secret: string, anyway = false): Promise<Opened> {
  const have = anyway ? undefined : getIdentity().session?.user.id;
  // A one-time token dies when the same link is opened somewhere else in this second. Then he gets a new one.
  for (let i = 0; i < 3; i++) {
    // Beside the database: it asks it eight times in a row, and from another part of the world that took six seconds.
    const { data, error } = await supabase.functions.invoke<Answer>("customer-link", { body: { token: secret, ...(have ? { have } : {}) }, region: SUPABASE_REGION });
    if (error || !data) return "lost";
    if (data.status === "same") return "in";
    if (data.status === "other") return { other: data.name ?? "" };
    if (data.status === "gone" || data.status === "busy") return data.status;
    if (data.status !== "open" || !data.token_hash) return "lost";
    const { error: no } = await supabase.auth.verifyOtp({ token_hash: data.token_hash, type: data.type ?? "magiclink" });
    if (!no) return "in";
    if (no.name === "AuthRetryableFetchError") return "lost";
  }
  return "lost";
}
