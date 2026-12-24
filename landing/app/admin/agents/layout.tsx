import type { Metadata } from "next";
import type { ReactNode } from "react";

// noindex: manager-only, behind the sign-in, and it lists real people.
export const metadata: Metadata = {
  title: "סוכנים",
  robots: { index: false, follow: false },
};

export default function AgentsLayout({ children }: { children: ReactNode }) {
  return children;
}
