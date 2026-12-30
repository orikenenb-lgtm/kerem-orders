import type { Metadata } from "next";
import type { ReactNode } from "react";
import { LINK_PICTURE } from "../../lib/share";

const description = "קישור אישי להזמנת צעצועים, בלי סיסמה.";

export const metadata: Metadata = {
  title: "כניסה להזמנה",
  description,
  // A door for one person, and not a page to be found.
  robots: { index: false, follow: false },
  referrer: "no-referrer",
  // What WhatsApp shows under the link. The same for everybody: it does not get the part behind the #.
  openGraph: { type: "website", siteName: "כרם טויס", locale: "he_IL", title: "הזמנה מכרם טויס", description, images: LINK_PICTURE },
};

export default function GoLayout({ children }: { children: ReactNode }) {
  return children;
}
