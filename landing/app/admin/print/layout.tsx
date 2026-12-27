import type { Metadata } from "next";
import type { ReactNode } from "react";

// The title is also the name of the file when he saves it as PDF (page.tsx puts the customer into it).
export const metadata: Metadata = { title: "הדפסת הזמנה" };

export default function PrintLayout({ children }: { children: ReactNode }) {
  return children;
}
