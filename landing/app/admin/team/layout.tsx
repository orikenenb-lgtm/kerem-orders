import type { Metadata } from "next";
import type { ReactNode } from "react";

// noindex: owner-only, behind the sign-in, and it lists real people.
export const metadata: Metadata = {
  title: "ניהול הרשאות",
  robots: { index: false, follow: false },
};

export default function TeamLayout({ children }: { children: ReactNode }) {
  return children;
}
