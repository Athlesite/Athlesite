"use client";

/**
 * The Studio lab's one React connection to the draft adapter.
 *
 * It does three things and no more: it hands the adapter's current view to React, it sends what is waiting when the
 * tab is hidden, and it asks the adapter to check who is signed in when the tab is shown again (a sign-out or switch
 * made in another tab may not have been reported). Everything about identity, saving and conflicts is the adapter's.
 */

import { useEffect, useMemo, useSyncExternalStore } from "react";

import type { StudioAdapterView, StudioDraftAdapter } from "@/lib/studio-draft-adapter";

/** The adapter as an external store: the latest view is kept, so React sees one object until the adapter reports. */
function storeOf(adapter: StudioDraftAdapter) {
  let current: StudioAdapterView | null = null;
  return {
    getSnapshot: (): StudioAdapterView => (current ??= adapter.view()),
    subscribe(listener: () => void) {
      const off = adapter.onChange((view) => {
        current = view;
        listener();
      });
      // Anything that happened between the first render and now.
      current = adapter.view();
      return off;
    },
  };
}

const NOTHING = { getSnapshot: () => null, subscribe: () => () => {} };

export function useStudioDraft(adapter: StudioDraftAdapter | null): StudioAdapterView | null {
  const store = useMemo(() => (adapter ? storeOf(adapter) : NOTHING), [adapter]);
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot, () => null);

  useEffect(() => {
    if (!adapter) return;
    const visibility = () => {
      if (document.visibilityState === "hidden") void adapter.flush();
      else if (document.visibilityState === "visible") void adapter.recheck();
    };
    const restored = (event: Event) => {
      if ((event as PageTransitionEvent).persisted) void adapter.recheck();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pageshow", restored);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pageshow", restored);
    };
  }, [adapter]);

  return adapter ? view : null;
}
