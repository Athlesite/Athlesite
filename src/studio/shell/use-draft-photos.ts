"use client";

/**
 * The Studio's draft photos for one draft load of one account.
 *
 * The scope is made when a draft is shown and dropped, with everything it holds, the moment the key (the identity epoch and
 * the draft load) changes or nothing may be shown. A scope that finishes opening after that is dropped at once. What this
 * returns is only ever the scope of the CURRENT key.
 */

import { useEffect, useState, useSyncExternalStore } from "react";

import type { DraftPhotoScope, PhotoSnapshot } from "@/studio/draft-photos";

export type PhotoSource = { open(): Promise<DraftPhotoScope | null> };

const NONE: PhotoSnapshot = { displays: new Map(), loading: new Set(), busy: false, notice: null, orphans: [] };
const never = () => () => undefined;

export function useDraftPhotos(source: PhotoSource | undefined, key: string, enabled: boolean): { scope: DraftPhotoScope | null; snap: PhotoSnapshot } {
  const [held, setHeld] = useState<{ key: string; scope: DraftPhotoScope } | null>(null);
  useEffect(() => {
    if (!source || !enabled) return;
    let alive = true;
    let made: DraftPhotoScope | null = null;
    void source.open().then((scope) => {
      if (!scope) return;
      if (!alive) return void scope.dispose();
      made = scope;
      setHeld({ key, scope });
    });
    return () => {
      alive = false;
      made?.dispose();
      made = null;
      setHeld(null);
    };
  }, [source, key, enabled]);
  const scope = held && held.key === key && enabled ? held.scope : null;
  const snap = useSyncExternalStore(scope ? scope.subscribe : never, scope ? scope.snapshot : () => NONE, () => NONE);
  return { scope, snap };
}
