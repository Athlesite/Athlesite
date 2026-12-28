"use client";

import { useSyncExternalStore } from "react";

import type { Publishing, PublishSnapshot } from "@/studio/shell/publishing";

const NONE = { subscribe: () => () => {}, snapshot: () => null };

/** The publishing of one account as React sees it; null without a connection to publish through. */
export function usePublishing(publishing: Publishing | undefined): PublishSnapshot | null {
  const source = publishing ?? NONE;
  return useSyncExternalStore(source.subscribe, source.snapshot, () => null);
}
