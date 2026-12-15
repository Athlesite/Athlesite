"use client";

/**
 * React wrapper around draft-editor.ts.
 *
 * NOT CONNECTED. No page or component imports this.
 *
 * `deps` are read when the component mounts; remount it (with a `key`) to change them.
 * Leaving the component drops what was not saved, so before moving on within the app,
 * await `flush` and stay if it answers false. Closing or reloading the tab asks first, and hiding the tab sends early.
 *
 * Showing the tab again, or returning to the page from the back-forward cache, checks who is
 * signed in once: a switch made in another tab while this one was hidden may not have been
 * reported. That is one check per return to the page, never a timer.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { supabaseDraftBackend } from "@/lib/draft-backend";
import {
  createDraftEditor,
  supabaseDraftAuth,
  type DraftEditor,
  type DraftEditorDeps,
  type DraftView,
} from "@/lib/draft-editor";

const LOADING: DraftView = { status: "loading" };
const NOTHING_PRIVATE = new Set<DraftView["status"]>(["loading", "signed-out", "account-changed", "unavailable"]);

export function useDraftEditor(deps?: DraftEditorDeps): { draft: DraftView; reload: () => void } {
  const [given] = useState(() => deps);
  const [draft, setDraft] = useState<DraftView>(LOADING);
  const editorRef = useRef<DraftEditor | null>(null);

  useEffect(() => {
    // Made here, never during render: the server has no browser session.
    // A view that shows nothing private (hidden, loading, unavailable) replaces whatever was on
    // screen at once, not at React's next convenience, and never as a transition React may hold
    // back: the previous account's draft or form must not stay rendered. (flushSync also takes
    // the update out of any surrounding transition.)
    const publish = (view: DraftView) => {
      if (NOTHING_PRIVATE.has(view.status)) flushSync(() => setDraft(view));
      else setDraft(view);
    };
    const editor = createDraftEditor(given ?? { backend: supabaseDraftBackend(), auth: supabaseDraftAuth() }, publish);
    editorRef.current = editor;

    const beforeUnload = (event: Event) => {
      if (editor.hasUnsavedWork()) event.preventDefault();
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") void editor.flush();
      else if (document.visibilityState === "visible") void editor.verify();
    };
    const restored = (event: Event) => {
      if ((event as PageTransitionEvent).persisted) void editor.verify();
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pageshow", restored);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pageshow", restored);
      editor.stop();
      editorRef.current = null;
    };
  }, [given]);

  const reload = useCallback(() => editorRef.current?.reload(), []);
  return { draft, reload };
}
