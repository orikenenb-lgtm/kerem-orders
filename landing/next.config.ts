import type { NextConfig } from "next";
import { featureFlags } from "./lib/featureFlags";

// Static export for GitHub Pages. The site is served from a project subpath
// (https://<user>.github.io/kerem-orders/), so basePath/assetPrefix are applied
// in production builds only — local `npm run dev` stays at the root.
const isProd = process.env.NODE_ENV === "production";
const basePath = isProd ? "/kerem-orders" : "";

// supabase-js always brings its Realtime and Storage parts: with what they pull
// in, 28 KB (gzip) of every first load. The site opens no Realtime channel, and
// only one screen uploads a file (lib/storage.ts loads the real part then).
const slimClient = {
  "@supabase/realtime-js": "./lib/stubs/realtime.ts",
  "@supabase/storage-js": "./lib/stubs/storage.ts",
};

const nextConfig: NextConfig = {
  output: "export",
  basePath,
  assetPrefix: basePath,
  // Each page exports as a folder (view/index.html instead of view.html), so
  // shared links work both with and without a trailing slash on GitHub Pages.
  trailingSlash: true,
  images: { unoptimized: true },
  turbopack: { resolveAlias: featureFlags.ff_slim_client ? slimClient : {} },
  // Smaller script files (Next's default is 50000): less code is packed into several
  // of them. Whoever goes from the home page to a product downloads 20 KB less in all,
  // a worker 42 KB, for 1 to 4 more files on a page. Only the packing changes.
  experimental: { turbopackChunking: { minChunkSize: 20000 } },
  env: {
    NEXT_PUBLIC_BASE_PATH: basePath,
    // Same value in every build worker; "dev" (no auto-reload) outside CI.
    NEXT_PUBLIC_BUILD_ID: process.env.GITHUB_SHA ?? "dev",
  },
};

export default nextConfig;
