"use client";

// What only a manager has in the catalogue: the customer of the order, and its prices. Nobody else downloads it.

import { useEffect, useState } from "react";

export type Kit = typeof import("./ManagerParts");
let kit: Kit | null = null;
/** null = he is no manager, or it is on its way. `again`: when this changes and it did not come yet, it is asked for once more. */
export function useManagerKit(isManager: boolean, again?: unknown): Kit | null {
  const [, setHere] = useState(!!kit);
  useEffect(() => { if (isManager && !kit) void import("./ManagerParts").then((m) => { kit = m; setHere(true); }, () => { /* no network */ }); }, [isManager, again]);
  return isManager ? kit : null;
}
