import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "חשבוניות וזיכויים" };

export default function DocumentsLayout({ children }: { children: ReactNode }) {
  return children;
}
