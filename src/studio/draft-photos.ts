/**
 * One account's draft photos in the Studio: what is shown, what was uploaded, and what is left to clean up.
 *
 * A scope belongs to ONE sign-in of ONE account and is dropped (`dispose`) the moment the editor's identity changes. After
 * that every answer that arrives is ignored: nothing a request of account A returns can reach B's Studio, preview or cover.
 * Nothing private is held anywhere else: the photo's small preview copy and fingerprint live here, in memory, and go with it.
 *
 * What it does:
 *   - `upload`: new random path, never over an existing object. It does NOT save the path: the Studio does, through its
 *     ordinary edit (so the draft's own revision check and autosave decide, and Undo works). An upload whose answer never
 *     came is `unknown` and is never sent again; its path is kept for cleanup.
 *   - `want`: the photo for the path the draft names: the owner's authenticated download, a small preview copy, and the
 *     SHA-256 of the exact bytes downloaded. Nothing about publishing is created.
 *   - `settle`: once the draft is CONFIRMED saved, STRAYS are deleted, once each. A stray is an upload of this scope that no
 *     draft has ever named: one the Studio declined (`release`), or one whose answer never came. A deletion that fails is
 *     reported as left for cleanup and is not retried by itself.
 *
 * What it never does (design-v1.11 section 4): delete a photo because it was replaced or removed. Undo and Redo in this tab,
 * the history of another tab, or another tab's unsaved draft may still name it, and no tab can see all of those. So a path
 * the Studio's page has named even once is out of this file's reach for good. The files stay in the athlete's private
 * folder; clearing them later needs a retention rule kept by the server, which is the founders' decision.
 */

import {
  deleteDraftPhoto,
  downloadDraftPhoto,
  sha256Hex,
  uploadDraftPhoto,
  type MediaTransport,
  type PreviewMaker,
} from "@/lib/draft-media";

export type PhotoDisplay = {
  /** Changes whenever the shown photo does. */
  id: number;
  path: string;
  /** A bounded copy for looking at: a `data:` address. Never the stored bytes, never a link. */
  dataUrl: string;
  /** SHA-256 of the exact bytes of the stored object (the ones previewed). Calculated only. */
  sha256: string;
  type: string;
  bytes: number;
};

export type PhotoNotice =
  | { kind: "uploading"; message: string }
  | { kind: "uploaded"; message: string }
  | { kind: "refused"; message: string }
  | { kind: "upload-unknown"; message: string }
  | { kind: "preview-failed"; message: string }
  | { kind: "cleanup-failed"; message: string }
  | { kind: "removed"; message: string }
  /** The upload went up but the draft changed meanwhile, so it was not added. */
  | { kind: "not-added"; message: string };

export type PhotoSnapshot = {
  /** Previews by path, for the paths this scope has been asked about. */
  displays: ReadonlyMap<string, PhotoDisplay>;
  /** Paths being fetched now. */
  loading: ReadonlySet<string>;
  busy: boolean;
  notice: PhotoNotice | null;
  /** Strays that could not be deleted and are left for cleanup. */
  orphans: readonly string[];
};

export type UploadOutcome =
  | { kind: "uploaded"; path: string }
  | { kind: "refused"; message: string }
  | { kind: "unknown" }
  /** The scope ended while the request was out: its answer is ignored. */
  | { kind: "ignored" };

export type DraftPhotoScope = {
  snapshot(): PhotoSnapshot;
  subscribe(listener: () => void): () => void;
  upload(file: Blob): Promise<UploadOutcome>;
  want(path: string | null): void;
  /**
   * The Studio will not add this upload to the draft (the draft changed while it went up): it is a stray from now on.
   * Does nothing for a path the page has already named.
   */
  release(path: string): void;
  /** What the Studio's page names now, and whether the draft is confirmed saved. Only strays are ever deleted. */
  settle(state: { current: string | null; saved: boolean }): void;
  /** Says what became of an upload once the Studio has made its own edit (so the words follow the draft, not the request). */
  note(notice: PhotoNotice | null): void;
  dispose(): void;
};

/** Gets a chosen file ready to send (the app takes the camera's hidden details, such as the place, out of it), or says why not. */
export type PhotoPreparer = (file: File) => Promise<{ ok: true; file: Blob } | { ok: false; message: string }>;

export function createDraftPhotoScope(options: { transport: MediaTransport; ownerId: string; preview: PreviewMaker; prepare?: PhotoPreparer }): DraftPhotoScope {
  const { transport, ownerId, preview, prepare } = options;
  const listeners = new Set<() => void>();
  const displays = new Map<string, PhotoDisplay>();
  const loading = new Set<string>();
  const failed = new Set<string>();
  /** Uploaded here, and neither named by the page nor declined yet: a photo about to be chosen. */
  const pending = new Set<string>();
  /** Uploaded here (or perhaps uploaded: no answer came) and never named by any draft. The only objects ever deleted. */
  const strays = new Set<string>();
  const deleting = new Set<string>();
  const orphans = new Set<string>();
  const controller = new AbortController();
  let disposed = false;
  let uploads = 0;
  let nextId = 1;
  let notice: PhotoNotice | null = null;
  let snap: PhotoSnapshot = { displays, loading, busy: false, notice, orphans: [] };

  const publish = () => {
    snap = { displays: new Map(displays), loading: new Set(loading), busy: uploads > 0, notice, orphans: [...orphans] };
    listeners.forEach((fn) => fn());
  };
  const say = (next: PhotoNotice | null) => { notice = next; publish(); };

  async function show(path: string, bytes: ArrayBuffer, type: string): Promise<boolean> {
    const [sha256, small] = await Promise.all([sha256Hex(bytes), preview(bytes, type)]);
    if (disposed) return false;
    if (small === null) return false;
    displays.set(path, { id: nextId++, path, dataUrl: small, sha256, type, bytes: bytes.byteLength });
    return true;
  }

  return {
    snapshot: () => snap,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    async upload(file) {
      if (disposed) return { kind: "ignored" };
      uploads += 1;
      say({ kind: "uploading", message: "Uploading your photo…" });
      try {
        const ready = prepare ? await prepare(file as File) : { ok: true as const, file };
        if (disposed) return { kind: "ignored" };
        if (!ready.ok) {
          say({ kind: "refused", message: ready.message });
          return { kind: "refused", message: ready.message };
        }
        // The bytes shown are the bytes sent: read once, before anything leaves.
        const type = ready.file.type;
        const bytes = await ready.file.arrayBuffer();
        const result = await uploadDraftPhoto(transport, ownerId, new Blob([bytes], { type }));
        if (disposed) return { kind: "ignored" };
        if (result.kind === "refused") {
          say({ kind: "refused", message: result.message });
          return { kind: "refused", message: result.message };
        }
        if (result.kind === "unknown") {
          strays.add(result.path);
          say({ kind: "upload-unknown", message: "Not sure the photo uploaded, so it wasn’t added and your draft is as it was. Choose it again to try once more." });
          return { kind: "unknown" };
        }
        pending.add(result.path);
        const shown = await show(result.path, bytes, type);
        if (disposed) return { kind: "ignored" };
        if (!shown) say({ kind: "preview-failed", message: "The photo was uploaded, but it couldn’t be opened to preview." });
        else publish();
        return { kind: "uploaded", path: result.path };
      } finally {
        uploads -= 1;
        if (!disposed) publish();
      }
    },

    want(path) {
      if (disposed || path === null || displays.has(path) || loading.has(path) || failed.has(path)) return;
      loading.add(path);
      publish();
      void (async () => {
        const got = await downloadDraftPhoto(transport, ownerId, path, controller.signal);
        if (disposed) return;
        loading.delete(path);
        if (got.kind === "ok" && (await show(path, got.bytes, got.type))) return void publish();
        if (disposed) return;
        failed.add(path);
        say({ kind: "preview-failed", message: got.kind === "missing" ? "The photo your draft names isn’t there any more. Upload it again." : "Your photo couldn’t be opened to preview. Your draft still names it." });
      })();
    },

    release(path) {
      if (disposed) return;
      if (pending.delete(path)) strays.add(path);
    },

    settle({ current, saved }) {
      if (disposed) return;
      // Named once, kept for good: whatever replaces or removes it later, an Undo or another tab may still want it.
      if (current !== null) {
        pending.delete(current);
        strays.delete(current);
      }
      if (!saved) return;
      for (const path of [...strays]) {
        if (deleting.has(path)) continue;
        deleting.add(path);
        void deleteDraftPhoto(transport, ownerId, path).then((result) => {
          if (disposed) return;
          deleting.delete(path);
          strays.delete(path);
          if (result === "deleted" || result === "missing") {
            displays.delete(path);
            return void publish();
          }
          orphans.add(path);
          // That the photo may not have uploaded matters more to the athlete than its leftover copy, which is counted on its own line.
          if (notice?.kind === "upload-unknown") return void publish();
          say({ kind: "cleanup-failed", message: "Your draft is saved. A leftover copy of a photo that wasn’t added couldn’t be deleted and is left for cleanup." });
        });
      }
    },

    note: (next) => say(next),

    dispose() {
      disposed = true;
      controller.abort();
      displays.clear();
      loading.clear();
      strays.clear();
      pending.clear();
      orphans.clear();
      listeners.clear();
      notice = null;
      snap = { displays: new Map(), loading: new Set(), busy: false, notice: null, orphans: [] };
    },
  };
}
