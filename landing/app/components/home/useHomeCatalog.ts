"use client";

// The categories and the few products of the home page.

import { useEffect, useMemo, useState } from "react";
import { useCatalog, type Category, type FirstScreen, type Row } from "../../../lib/catalogStore";
import { featureFlags } from "../../../lib/featureFlags";
import { supabase } from "../../../lib/supabaseClient";

/** app/page.tsx puts as many into the HTML. */
export const SHOWCASE_SIZE = 8;

/** null = loading, "error" = hide the section, [] = nothing to show (hidden). */
export type HomeCatalog = { categories: Category[] | null | "error"; products: Row[] | null | "error" };

const named = (all: readonly Category[]) => all.filter((c) => typeof c?.category === "string" && c.category.trim() !== "" && Number(c.n) > 0);
const showable = (all: readonly Row[]) => all.filter((p) => p?.id && p?.name).slice(0, SHOWCASE_SIZE);

/** From the public catalogue on this phone: what the HTML had, then the news. */
function useFromStore(first: FirstScreen): HomeCatalog {
  const c = useCatalog("public", first);
  return useMemo(() => {
    if (c.status === "loading") return { categories: null, products: null };
    if (c.status === "error") return { categories: "error", products: "error" };
    return { categories: named(c.categories), products: showable(c.rows) };
  }, [c.status, c.categories, c.rows]);
}

/** Two calls of its own, as before the local catalogue (ff_local_catalog off). */
function useFromServer(): HomeCatalog {
  const [data, setData] = useState<HomeCatalog>({ categories: null, products: null });
  useEffect(() => {
    let alive = true;
    const got = (news: Partial<HomeCatalog>) => { if (alive) setData((d) => ({ ...d, ...news })); };
    supabase.rpc("catalog_public_categories").then(
      ({ data, error }) => got({ categories: error || !Array.isArray(data) ? "error" : named(data as Category[]) }),
      () => got({ categories: "error" }),
    );
    supabase.rpc("catalog_public", { q: null, cat: "all", lim: SHOWCASE_SIZE, off: 0 }).then(
      ({ data, error }) => got({ products: error || !Array.isArray(data) ? "error" : showable(data as Row[]) }),
      () => got({ products: "error" }),
    );
    return () => { alive = false; };
  }, []);
  return data;
}

export const useHomeCatalog: (first: FirstScreen) => HomeCatalog = featureFlags.ff_local_catalog ? useFromStore : useFromServer;
