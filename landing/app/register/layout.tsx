import type { Metadata } from "next";
import type { ReactNode } from "react";
import { LINK_PICTURE } from "../../lib/share";

// Pass-through server layout: route title for the client page (root template
// appends the brand), and its own words for Google and WhatsApp.
const description = "פתיחת חשבון בכרם טויס — סיטונאות צעצועים ומתנות. כמה פרטים, ואפשר להזמין מיד.";

export const metadata: Metadata = {
  title: "פתיחת חשבון",
  description,
  // What WhatsApp shows under the link. The whole object: Next does not mix it with the one of app/layout.tsx.
  openGraph: { type: "website", siteName: "כרם טויס", locale: "he_IL", title: "פתיחת חשבון — כרם טויס", description, images: LINK_PICTURE },
};

export default function RegisterLayout({ children }: { children: ReactNode }) {
  return children;
}
