"use client";

// /product/?id=…: a link to a product, a reload, a new tab. From the catalogue a
// product opens without leaving the page (app/catalog/Catalog.tsx).

import { Suspense, useEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import SiteFooter from "../components/SiteFooter";
import SiteHeader from "../components/SiteHeader";
import { useAuth } from "../../lib/auth";
import { useOpenProduct } from "./address";
import ProductView, { ProductFrame } from "./ProductView";
import { toLogin } from "../../lib/wanted";

/** The id, also after a similar product was opened in this page. */
function OpenProduct() {
  // On the way to another page the address changes before the page does, and
  // then this is still the product to show.
  const asked = useSearchParams().get("id") ?? "";
  return <ProductView id={useOpenProduct(undefined, asked) ?? asked} />;
}

export default function ProductRoute() {
  const router = useRouter();
  const { session, loading } = useAuth();
  // "ended": as in catalog/Catalog.tsx.
  const wasIn = useRef(false);
  useEffect(() => {
    if (session) wasIn.current = true;
    else if (!loading) toLogin(router, wasIn.current ? "?ended=1" : "");
  }, [loading, session, router]);
  return (
    <>
      <SiteHeader />
      <Suspense fallback={<ProductFrame />}>
        <OpenProduct />
      </Suspense>
      <SiteFooter />
    </>
  );
}
