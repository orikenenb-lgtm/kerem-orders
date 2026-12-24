"use client";

// /product/?id=…: a link to a product, a reload, a new tab. From the catalogue a
// product opens without leaving the page (app/catalog/Catalog.tsx).

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import SiteFooter from "../components/SiteFooter";
import SiteHeader from "../components/SiteHeader";
import { useAuth } from "../../lib/auth";
import { useOpenProduct } from "./address";
import ProductView, { ProductFrame } from "./ProductView";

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
  useEffect(() => {
    if (!loading && !session) router.replace("/login");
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
