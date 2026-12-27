import type { Metadata } from "next";
import type { ReactNode } from "react";

// noindex: manager-only, and it shows what real people owe and bought. Same treatment as the rest of /admin.
export const metadata: Metadata = { title: "כרטיס לקוח", robots: { index: false, follow: false } };

export default function CustomerLayout({ children }: { children: ReactNode }) {
  return children;
}
