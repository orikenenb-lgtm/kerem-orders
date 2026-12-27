"use client";

import type { ReactNode } from "react";
import { addCopies } from "../../../lib/imageMirror";
import { MIRRORED_OFF } from "../../../lib/imageMirror.off.data";

// Managers see products that customers no longer do: finished, hidden, in old
// orders and quotes. Their photos have copies as well, in a list that only the
// management screens load. At the top level and not in an effect: the list has to
// be there before the first photo is drawn.
addCopies(MIRRORED_OFF);

export default function OffCopies({ children }: { children: ReactNode }) {
  return children;
}
