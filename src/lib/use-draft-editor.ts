"use client";

/**
 * React wrapper around draft-editor.ts.
 *
 * Used by the Studio, which the app shows only while its pilot switch is on (studio-pilot.ts; off by default).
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
import { tabDraftBackend } from "@/lib/draft-backend";
import {
  createDraftEditor,
  tabDraftAuth,
  type DraftEditor,
  type DraftEditorDeps,
  type DraftView,
  type SignOutTicket,
} from "@/lib/draft-editor";

const LOADING: DraftView = { status: "loading" };
const NOTHING_PRIVATE = new Set<DraftView["status"]>(["loading", "signed-out", "account-changed", "unavailable"]);

export function useDraftEditor(deps?: DraftEditorDeps): {
  draft: DraftView;
  reload: () => void;
  /**
   * See `DraftEditor.prepareSignOut` (founder decision 1): the app's sign-out flow. Confirm with the returned ticket's
   * `confirm`, never with another answer's (B2 review 11).
   */
  prepareSignOut: () => Promise<SignOutTicket>;
} {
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
    const editor = createDraftEditor(given ?? { backend: tabDraftBackend(), auth: tabDraftAuth() }, publish);
    editorRef.current = editor;

    // Only the VERIFIED account's own unsaved work prompts (editor-identity.md). Both forms, for browsers
    // that still read `returnValue`. A browser may skip the prompt anyway (no interaction yet, mobile);
    // nothing here can promise it.
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!editor.hasUnsavedWork()) return;
      event.preventDefault();
      event.returnValue = "";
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
  const prepareSignOut = useCallback(
    async (): Promise<SignOutTicket> =>
      editorRef.current ? editorRef.current.prepareSignOut() : { check: "not-verified", confirm: () => false },
    []
  );
  return { draft, reload, prepareSignOut };
}
