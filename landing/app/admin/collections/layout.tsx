import type { Metadata } from "next";
import type { ReactNode } from "react";

// Pass-through server layout: the name of the browser tab says which screen
// this is. noindex is inherited from the admin layout above.
export const metadata: Metadata = {
  title: "קטלוגים ללקוחות",
};

export default function CollectionsLayout({ children }: { children: ReactNode }) {
  return children;
}
