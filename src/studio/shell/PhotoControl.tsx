"use client";

/**
 * The cover photo in the Cover section (design-v1.10 `editors.js`, trimmed to what a draft can keep: one private photo).
 * It says what is true: the photo is in the athlete's own private draft folder and is NOT published; whether
 * it has been uploaded, whether the draft has it yet, and what is left for cleanup are told apart.
 */

import { useRef } from "react";

import type { PhotoDisplay, PhotoNotice } from "@/studio/draft-photos";

export type PhotoPanel = {
  display: PhotoDisplay | null;
  /** The draft names a photo (the Studio's own profile has a path). */
  named: boolean;
  loading: boolean;
  busy: boolean;
  /** The draft is confirmed saved, with nothing waiting. */
  saved: boolean;
  notice: PhotoNotice | null;
  orphans: number;
  upload(file: File): void;
  remove(): void;
};

export function PhotoControl({ photo }: { photo: PhotoPanel }) {
  const input = useRef<HTMLInputElement>(null);
  const has = photo.named;
  // The words follow the draft, not the request: an upload or a removal is told as saved once the draft is confirmed saved.
  const n = photo.notice;
  const words = (n?.kind === "uploaded" && photo.saved ? "Saved to your draft. Only you can see it; nothing is published."
      : n?.kind === "removed" && photo.saved ? "Photo removed from your draft. The file stays private to you, so Undo can bring it back."
      : n?.message)
    ?? (photo.busy ? "Working on your photo…"
      : has && !photo.saved ? "Your photo is uploaded. Saving it to your draft…"
      : null);
  return (
    <div className="photo-edit" data-testid="photo-control" data-fieldkey="heroPhoto">
      <p className="hint photo-private">Private: only you can see this photo. Nothing is published.</p>
      {photo.display ? (
        <div className="photo-stage" data-testid="photo-preview">
          {/* eslint-disable-next-line @next/next/no-img-element -- a small in-memory copy as a data address; there is no file to optimise */}
          <img src={photo.display.dataUrl} alt="Your cover photo, as a small preview" />
        </div>
      ) : has ? (
        <p className="photo-empty" role="status">{photo.loading ? "Opening your photo…" : "Your draft names a photo that couldn’t be opened."}</p>
      ) : (
        <p className="photo-empty">No cover photo yet. A tall, well-lit photo of you in action or in uniform works best.</p>
      )}
      <div className="photo-buttons">
        <input
          ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden data-testid="photo-input"
          onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) photo.upload(file); }}
        />
        <button type="button" className="btn" disabled={photo.busy} onClick={() => input.current?.click()}>{has ? "Replace photo" : "Upload a photo"}</button>
        {has ? <button type="button" className="btn" disabled={photo.busy} onClick={photo.remove}>Remove photo</button> : null}
      </div>
      <p className="hint" role="status" aria-live="polite" data-testid="photo-notice" data-kind={photo.notice?.kind ?? ""}>{words}</p>
      {photo.orphans > 0 ? <p className="hint" role="status" data-testid="photo-orphans">{photo.orphans === 1 ? "1 leftover photo copy is left for cleanup." : `${photo.orphans} leftover photo copies are left for cleanup.`}</p> : null}
    </div>
  );
}
