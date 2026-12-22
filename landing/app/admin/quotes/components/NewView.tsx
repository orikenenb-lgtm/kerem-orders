"use client";

// A new quote: choose a customer, add products, then the same review and submit
// as a correction. The editor itself lives in EditView.tsx.

import { useCallback, useEffect, useState } from "react";
import { muted } from "./styles";
import type { NewViewProps } from "./api";
import { draftKey, Editor, openNew, readDraft, StopScreen, type Ready, type Stop } from "./EditView";

export default function NewView({ correctionId, ...common }: NewViewProps) {
  const { user, access, navigate } = common;
  const [no, setNo] = useState(0);
  const [opened, setOpened] = useState<{ no: number; key: string; r: Ready | Stop } | null>(null);
  useEffect(() => {
    let live = true;
    // The draft being written has one place; a draft opened by link has its own, unless it is the same one.
    const main = draftKey(user.id, "new");
    const key = !correctionId || readDraft(main)?.id === correctionId ? main : draftKey(user.id, correctionId);
    void openNew({ cid: correctionId, userId: user.id, access, key }).then((r) => { if (live) setOpened({ no, key, r }); });
    return () => { live = false; };
  }, [no, correctionId, user.id, access]);
  const reload = useCallback(() => setNo((n) => n + 1), []);
  const done = useCallback(() => undefined, []);
  const back = { label: "לרשימת ההצעות", to: {} };

  if (!opened || opened.no !== no) return <p role="status" style={muted}>טוען…</p>;
  const { r, key } = opened;
  if (r.kind === "stop") return <StopScreen r={r} draftKeyOf={key} navigate={navigate} onReload={reload} back={back} />;
  return <Editor key={no} {...common} opened={r} storageKey={key} store={null} lostTo={null} onReload={reload} onFinished={done} back={back} />;
}
