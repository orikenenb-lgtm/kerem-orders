"use client";

import Link from "next/link";
import SiteHeader from "../../components/SiteHeader";
import { featureFlags } from "../../../lib/featureFlags";
import { tokens } from "../../../lib/ui";

/** "ניהול", the way back above the title: as high as a finger, and nothing around it moves. */
export const crumbLink: React.CSSProperties = { color: tokens.accent, textDecoration: "none", display: "inline-block", padding: "0.8rem 0.6rem", margin: "-0.8rem -0.6rem" };

/** An admin page while the phone does not know yet who is here: its own frame,
 *  with the menu, instead of an empty page. The sizes are those of the pages. */
export default function AdminFrame({ title, crumb, width }: { title: string; crumb: string; width: number }) {
  if (!featureFlags.ff_staff_fast) return null;
  return (
    <>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} style={{ maxWidth: width, margin: "0 auto", padding: "clamp(1.25rem,4vw,2.5rem) clamp(1rem,4vw,2.5rem) 5rem" }}>
        <div style={{ fontFamily: tokens.assistant, fontSize: "0.85rem", color: tokens.dim, marginBottom: "0.8rem" }}>
          <Link href="/admin/?tab=products" style={crumbLink}>ניהול</Link> · {crumb}
        </div>
        <h1 style={{ fontFamily: tokens.rubik, fontWeight: 800, fontSize: "clamp(1.5rem,4vw,2.2rem)", color: tokens.text }}>{title}</h1>
        <p role="status" style={{ fontFamily: tokens.assistant, color: tokens.dim }}>טוען…</p>
      </main>
    </>
  );
}
