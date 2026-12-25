import type { Metadata } from "next";
import { LINK_PICTURE } from "../../lib/share";

// A collection link is a bearer token: the 12-char slug is the only thing
// protecting a per-customer, discounted price list. Keeping it out of the
// sitemap is not enough — without this, one forward into an indexable surface
// makes that price list permanently searchable. Same treatment as /admin.
const description = "קטלוג שהוכן במיוחד בשבילכם — לצפייה בלבד.";
export const metadata: Metadata = {
  title: "קטלוג אישי",
  description,
  // What the link says in WhatsApp. (Without an address: the real one has the customer's key in it.)
  openGraph: { type: "website", siteName: "כרם טויס", locale: "he_IL", title: "קטלוג אישי — כרם טויס", description, images: LINK_PICTURE },
  robots: { index: false, follow: false },
};

export default function CollectionLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
