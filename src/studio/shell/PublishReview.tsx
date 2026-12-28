"use client";

/**
 * The Publish review (design-v1.4): "What visitors will see", with real values, what the athlete hid, film rows that do
 * not work yet, and what stays private. Every value shown is checked against the visitor page itself (publish-preview.ts).
 * Opening it builds that page with the same local preview render as the "View as visitor" button; the review itself
 * sends and stores nothing. Without `publishing` the Publish button is off and says why. With it (the lab's LOCAL backend and
 * its publisher, on this machine) Publish sends the reviewed revisions, once (publishing.ts). In the app publishing is closed, and says so. Built from the same projection as the
 * visitor view (publish-preview.ts), so it never promises a hidden or private section.
 * It describes one page only (review-binding.ts): when that page changes, its facts are withdrawn and the athlete checks again.
 */

import { useEffect, useRef, type ReactNode } from "react";

import type { PublishPreview } from "@/studio/shell/publish-preview";
import type { StoredRevision } from "@/studio/shell/review-binding";
import { usePlace } from "@/studio/shell/place";

export type PublishReviewProps = {
  preview: PublishPreview | null;
  problem: string | null;
  /** The page is no longer the one reviewed. */
  stale: boolean;
  /** Connected: the reviewed page is not saved yet, so there is no stored revision of it to publish. */
  unsaved: boolean;
  /** The one revision a publish request may name (not connected here), or null. */
  target: StoredRevision | null;
  onRecheck: () => void;
  onClose: () => void;
  onVisit: () => void;
  onAddName: () => void;
  /** `closed`: publishing is not open to anyone yet, and why. `onPublish` is null while this review may not be published. */
  publishing?: { onPublish: (() => void) | null; waitingFor: string | null; outcome: ReactNode; live: ReactNode; done: boolean; closed?: string | null };
};

export function PublishReview({ preview: checked, problem: found, stale, unsaved, target, onRecheck, onClose, onVisit, onAddName, publishing }: PublishReviewProps) {
  const app = usePlace() === "app";
  // Facts about a page that has changed since are not shown at all.
  const preview = stale ? null : checked;
  const problem = stale ? null : found;
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (typeof el.showModal === "function") el.showModal();
    else el.setAttribute("open", "");
    title.current?.focus({ preventScroll: true });
    // No `close` listener on purpose: closing here (React's dev double-mount does it) must not close the review in state.
    return () => { if (typeof el.close === "function" && el.open) el.close(); };
  }, []);

  const { shown, byYou, hidden, notWorking, needsName } = preview ?? { shown: [], byYou: [], hidden: [], notWorking: 0, needsName: false };
  const waiting = !stale && preview === null && problem === null;
  return (
    <dialog className="pub" ref={dialog} aria-labelledby="pub-title" onCancel={(e) => { e.preventDefault(); onClose(); }} data-testid="publish-review" data-reviewed-revision={target?.revision}>
      <div className="pub-card">
        <div className="pub-head">
          <h2 id="pub-title" tabIndex={-1} ref={title}>Review before publishing</h2>
          <button type="button" className="icon-btn pub-x" aria-label="Close" onClick={onClose}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <p className="pub-sub">{app ? (publishing?.closed ? "Check what visitors will see. Publishing isn’t open yet, so nothing goes online." : "Check what visitors will see.") : publishing ? "Check what visitors will see. This is the local lab: the page goes up on this computer only." : "Check what visitors will see. Publishing is not connected in this local preview, so nothing goes online."}</p>
        {publishing?.live}
        {publishing?.outcome}
        {stale ? <p className="pub-need" role="alert" data-testid="review-stale">Your page changed after you opened this. Check it again before you publish. <button type="button" className="link-btn" onClick={onRecheck}>Check it again</button></p> : null}
        {unsaved && !stale ? <p className="pub-note" role="status" data-testid="review-unsaved">Your latest changes aren’t saved yet. This page can’t be published until they are.</p> : null}
        <h3 className="pub-h">What visitors will see</h3>
        {waiting ? <p className="pub-note" role="status" data-testid="review-checking">Checking the page visitors would get…</p> : null}
        {problem !== null ? <p className="pub-need" role="alert" data-testid="review-problem">{problem}</p> : null}
        {preview !== null && shown.length > 0 ? <ul className="pub-list">{shown.map((x) => <li key={x}>{x}</li>)}</ul> : null}
        {preview !== null && shown.length === 0 ? <p className="pub-note">Only your name so far. Add more in the editor any time.</p> : null}
        <p className="pub-note">Your bio, photo and film titles are public. Check them for school names, contact details or anything you’d rather keep private.</p>
        {preview !== null && byYou.length > 0 ? <p className="pub-note" data-testid="hidden-by-you">Hidden by you: {byYou.join(", ")}.</p> : null}
        {preview !== null && notWorking > 0
          ? <p className="pub-note" data-testid="film-not-working">{notWorking} film {notWorking === 1 ? "row has" : "rows have"} no working link yet, so {notWorking === 1 ? "it doesn’t" : "they don’t"} show.</p>
          : null}
        {preview !== null && hidden.length > 0 ? <p className="pub-note" data-testid="private-for-now">Private for now, only you can see: {hidden.join(", ")}.</p> : null}
        <button type="button" className="link-btn pub-visit" onClick={onVisit}>See it as a visitor</button>
        {preview !== null && needsName
          ? <p className="pub-need" role="alert">Add your first name to publish. <button type="button" className="link-btn pub-name" onClick={onAddName}>Add it</button></p>
          : null}
        <div className="pub-actions">
          {publishing?.done ? null : <button type="button" className="btn btn-go pub-go" disabled={!publishing?.onPublish} aria-describedby="pub-proto" onClick={publishing?.onPublish ?? undefined}>Publish</button>}
          <button type="button" className="fr-skip pub-cancel" onClick={onClose}>{publishing?.done ? "Done" : "Not yet"}</button>
        </div>
        <p className="pub-proto" id="pub-proto">{app ? publishing?.waitingFor ?? "" : publishing ? publishing.waitingFor ?? "Local lab. Nothing leaves this computer." : "Local mock: publishing is not connected. Nothing goes online and nothing is stored."}</p>
      </div>
    </dialog>
  );
}
