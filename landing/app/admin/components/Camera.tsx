"use client";

import type { ComponentProps } from "react";
import Scanner from "../inventory/components/Scanner";
import { useBackCloses } from "./backCloses";

/** The camera of the stock count. It lies over the whole screen, so "back" closes it. */
export default function Camera(props: ComponentProps<typeof Scanner>) {
  useBackCloses(() => props.onClose());
  return <Scanner {...props} />;
}
