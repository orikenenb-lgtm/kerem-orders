"use client";

import { useSyncExternalStore } from "react";

const never = () => () => {};

/** A script that runs while the browser reads the HTML, before anything is painted.
 *  On the way from page to page there is no HTML, and React would only complain.
 *  `soon`: it changes nothing on the screen, so nothing waits for it, and it does not
 *  wait for the styles either. */
export default function HtmlScript({ code, soon }: { code: string; soon?: boolean }) {
  const inHtml = useSyncExternalStore(never, () => false, () => true);
  if (!inHtml) return null;
  return <script {...(soon ? { type: "module", async: true } : {})} dangerouslySetInnerHTML={{ __html: code }} />;
}
