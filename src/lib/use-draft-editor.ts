"use client";

/**
 * React wrapper around draft-editor.ts.
 *
 * NOT CONNECTED. No page or component imports this.
 *
 * `deps` are read when the component mounts; remount it (with a `key`) to change them.
 * Leaving the component drops what was not saved, so before moving on within the app,
 * await `flush` and stay if it answers false. Closing or reloading the tab asks first, and hiding the tab sends early.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { supabaseDraftBackend } from "@/lib/draft-backend";
import {
  createDraftEditor,
  supabaseDraftAuth,
  type DraftEditor,
  type DraftEditorDeps,
  type DraftView,
} from "@/lib/draft-editor";

const LOADING: DraftView = { status: "loading" };

export function useDraftEditor(deps?: DraftEditorDeps): { draft: DraftView; reload: () => void } {
  const [given] = useState(() => deps);
  const [draft, setDraft] = useState<DraftView>(LOADING);
  const editorRef = useRef<DraftEditor | null>(null);

  useEffect(() => {
    // Made here, never during render: the server has no browser session.
    const editor = createDraftEditor(given ?? { backend: supabaseDraftBackend(), auth: supabaseDraftAuth() }, setDraft);
    editorRef.current = editor;

    const beforeUnload = (event: Event) => {
      if (editor.hasUnsavedWork()) event.preventDefault();
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") void editor.flush();
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("visibilitychange", hidden);
      editor.stop();
      editorRef.current = null;
    };
  }, [given]);

  const reload = useCallback(() => editorRef.current?.reload(), []);
  return { draft, reload };
}
