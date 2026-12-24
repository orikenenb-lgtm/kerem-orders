import type { Metadata } from "next";
import { fontVariables } from "./fonts";
import "./globals.css";
import "./tokens.css";
import Providers from "./providers";
import A11yWidget from "./components/A11yWidget";
import AutoUpdate from "./components/AutoUpdate";
import ServiceWorker from "./components/ServiceWorker";
import { featureFlags } from "../lib/featureFlags";
import { HEAD_GUARD } from "../lib/headGuard";
import { SUPABASE_URL } from "../lib/supabaseUrl";

const base = process.env.NEXT_PUBLIC_BASE_PATH || "";

const SITE_DESCRIPTION =
  "אלפי צעצועים צבעוניים, מותגים מובילים ומחירי סיטונאות — הכול במקום אחד.";

export const metadata: Metadata = {
  // Absolute base for canonical/OG URL resolution on GitHub Pages.
  metadataBase: new URL("https://orikenenb-lgtm.github.io/kerem-orders/"),
  // Route layouts set a short page name; the template appends the brand —
  // so every tab/bookmark/share reads "X — כרם טויס" instead of one generic
  // title everywhere.
  title: {
    default: "כרם טויס — יבוא ושיווק צעצועים",
    template: "%s — כרם טויס",
  },
  description: SITE_DESCRIPTION,
  manifest: `${base}/manifest.json`,
  icons: {
    icon: `${base}/icons/icon-192.png`,
    apple: `${base}/icons/apple-touch-icon.png`,
  },
  // Open Graph without an image on purpose: there is no real logo/brand
  // asset in the project yet, and a made-up one is worse than none.
  openGraph: {
    type: "website",
    siteName: "כרם טויס",
    title: "כרם טויס — יבוא ושיווק צעצועים",
    description: SITE_DESCRIPTION,
    locale: "he_IL",
  },
  appleWebApp: {
    capable: true,
    title: "כרם טויס",
    statusBarStyle: "default",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="he"
      dir="rtl"
      // Which build this HTML belongs to: read by buildId() of lib/siteUpdate.ts.
      data-build={process.env.NEXT_PUBLIC_BUILD_ID}
      // Wave 7 (ff_new_theme): the kt-theme-new class switches the CSS
      // variables in tokens.css to the warm skin. Flag off → class absent →
      // :root values (identical to the old literals) apply everywhere.
      // 2026-11 (ff_premium_theme): kt-premium switches the same variables
      // to the purple/pastel skin; it is declared after kt-theme-new in
      // tokens.css, so with both classes present the premium values win.
      // Small scripts in the pages set marks on this element before React starts (DeepLink, SignedInMark).
      suppressHydrationWarning
      className={`${fontVariables}${featureFlags.ff_new_theme ? " kt-theme-new" : ""}${featureFlags.ff_premium_theme ? " kt-premium" : ""}`}
    >
      <head>
        {/* A page whose script files are gone since a deploy loads itself again. "module" and "async": an ordinary
            script waits for the styles above it, and all of the page waits with it (0.1-0.4 s on a slow line). */}
        <script type="module" async dangerouslySetInnerHTML={{ __html: HEAD_GUARD }} />
        {/* Every page talks to Supabase (data + product images) — open the
            connection during HTML parse instead of on first fetch. */}
        <link rel="preconnect" href={SUPABASE_URL} />
        {/* Data requests (REST/RPC/auth) are CORS fetches, which Chrome sends
            over a SEPARATE connection from <img> requests — warm that one too. */}
        <link rel="preconnect" href={SUPABASE_URL} crossOrigin="anonymous" />
      </head>
      <body>
        {/* Keyboard users can jump past the header straight to the content.
            Visually hidden until focused (styles in globals.css). */}
        <a href="#main-content" className="skip-link">
          דלגו לתוכן הראשי
        </a>
        <Providers>{children}</Providers>
        <AutoUpdate />
        <ServiceWorker />
        {featureFlags.ff_a11y_widget && <A11yWidget />}
      </body>
    </html>
  );
}
