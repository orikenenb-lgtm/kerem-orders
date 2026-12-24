"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useAuth } from "../../lib/auth";

/** To the whole catalogue: a customer gets his own, where his prices are, as in the menu. */
export default function CatalogLink({ className, children }: { className?: string; children: ReactNode }) {
  const { session } = useAuth();
  return <Link href={session ? "/catalog" : "/view"} className={className}>{children}</Link>;
}
