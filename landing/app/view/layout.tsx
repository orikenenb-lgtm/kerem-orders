import type { Metadata } from "next";
import type { ReactNode } from "react";
import { LINK_PICTURE } from "../../lib/share";

// The page itself is a client component and cannot export metadata — this
// pass-through server layout carries the route title (root template appends
// the brand).
const description = "קטלוג הצעצועים המלא של כרם טויס — לצפייה חופשית, בלי צורך בחשבון.";
export const metadata: Metadata = {
  title: "קטלוג המוצרים",
  description,
  // /view/?cat=… (twenty links on the home page) are all this one page.
  alternates: { canonical: "view/" },
  // What a link in WhatsApp says. Without it every link of the site said the same, with or without prices.
  openGraph: { type: "website", siteName: "כרם טויס", locale: "he_IL", title: "קטלוג המוצרים — כרם טויס", description, url: "view/", images: LINK_PICTURE },
};

export default function ViewLayout({ children }: { children: ReactNode }) {
  return children;
}
