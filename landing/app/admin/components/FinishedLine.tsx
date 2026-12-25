"use client";

// The line of the staff on the page of a product (app/product/ProductView.tsx). Customers never download it.

import { useSyncExternalStore } from "react";
import { tokens } from "../../../lib/ui";
import FinishedButton from "./FinishedButton";
import { stepOf, subscribe, type Product } from "./finishedMoves";

export default function FinishedLine({ product, onMoved }: { product: Product; onMoved?: () => void }) {
  // As soon as there is an answer, it takes the place of the question. So the line stays one line, and nothing under it moves.
  const asked = useSyncExternalStore(subscribe, () => !stepOf(product.id), () => true);
  return (
    <div role="group" aria-label="להנהלה" style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "0.2rem 0.8rem", borderTop: `1px dashed ${tokens.border}`, paddingTop: "0.7rem", fontFamily: tokens.assistant, fontSize: "0.88rem", color: tokens.dim }}>
      {asked && <span>להנהלה: המוצר נגמר?</span>}
      <FinishedButton product={product} onMoved={onMoved} />
    </div>
  );
}
