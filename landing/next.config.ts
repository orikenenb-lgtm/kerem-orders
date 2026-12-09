import type { NextConfig } from "next";

// Static export for GitHub Pages. The site is served from a project subpath
// (https://<user>.github.io/kerem-orders/), so basePath/assetPrefix are applied
// in production builds only — local `npm run dev` stays at the root.
const isProd = process.env.NODE_ENV === "production";
const basePath = isProd ? "/kerem-orders" : "";

const nextConfig: NextConfig = {
  output: "export",
  basePath,
  assetPrefix: basePath,
  // Each page exports as a folder (view/index.html instead of view.html), so
  // shared links work both with and without a trailing slash on GitHub Pages.
  trailingSlash: true,
  images: { unoptimized: true },
  env: {
    NEXT_PUBLIC_BASE_PATH: basePath,
    // Same value in every build worker; "dev" (no auto-reload) outside CI.
    NEXT_PUBLIC_BUILD_ID: process.env.GITHUB_SHA ?? "dev",
  },
};

export default nextConfig;
