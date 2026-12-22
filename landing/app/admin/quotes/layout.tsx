import type { Metadata } from "next";
import type { ReactNode } from "react";

// Pass-through server layout: gives the quotes screens their own tab title.
// noindex is inherited from the admin layout.
export const metadata: Metadata = {
  title: "הצעות מחיר",
};

export default function QuotesLayout({ children }: { children: ReactNode }) {
  return children;
}
