"use client";

/**
 * What the Publish dialog says once publishing is connected: how the last try ended, and the page that is up. The words are placeholders for Willy's review.
 */

import { useState } from "react";

import { REFUSAL_TEXT, WAITING_TEXT, type Publishing, type PublishSnapshot } from "@/studio/shell/publishing";

/** How the last try ended. Never says "live" unless the publisher said the page is up. */
export function PublishOutcome({ snap, publishing, onReload, onRecheck }: {
  snap: PublishSnapshot;
  publishing: Publishing;
  /** Loads the draft's newest version; null while unsaved changes would be lost. */
  onReload: (() => void) | null;
  onRecheck: () => void;
}) {
  const { state } = snap;
  if (state.kind === "idle") return null;
  if (state.kind === "sending") return <p className="pub-note" role="status" data-testid="publish-state" data-kind="sending">Publishing the page you checked…</p>;
  if (state.kind === "uncertain") {
    return (
      <p className="pub-need" role="alert" data-testid="publish-state" data-kind="uncertain" data-why={state.because}>
        {state.because ? `Your page isn’t published yet: ${WAITING_TEXT[state.because]} This try is still open and may still go through.` : "We don’t know yet whether your page was published."} {state.checking ? "Still checking…" : "Nothing new is sent while we find out. If it stays like this, change something on your page and check again: that settles it."}{" "}
        {state.checking ? null : <button type="button" className="link-btn" onClick={() => void publishing.check()}>Check now</button>}
      </p>
    );
  }
  if (state.kind === "refused") {
    return (
      <p className="pub-need" role="alert" data-testid="publish-state" data-kind="refused" data-why={state.why}>
        {REFUSAL_TEXT[state.why]}{" "}
        {state.why === "draft-changed"
          ? onReload ? <button type="button" className="link-btn" onClick={onReload}>Load the newest version</button> : null
          : ["page-changed", "photo"].includes(state.why) ? <button type="button" className="link-btn" onClick={onRecheck}>Check it again</button> : null}
      </p>
    );
  }
  return (
    <p className="pub-note" role="status" data-testid="publish-state" data-kind="published" data-still={state.stillPublished}>
      {state.stillPublished ? "Published. Visitors see the page you checked." : "It was published, and has been changed or taken down since."}
    </p>
  );
}

/** The page that is up, with the way to take it down. Works whatever the draft or a publish is doing. */
export function LiveNow({ snap, publishing }: { snap: PublishSnapshot; publishing: Publishing }) {
  const [asking, setAsking] = useState(false);
  const { live, takingDown } = snap;
  if (live === undefined || live === null) return null;
  if (live === "unknown") return <p className="pub-note" role="status" data-testid="live-unknown">Couldn’t read whether your page is up. <button type="button" className="link-btn" onClick={() => void publishing.readLive()}>Try again</button></p>;
  if (!live.isPublished) return null;
  return (
    <div className="pub-live" data-testid="live-now" data-revision={live.revision}>
      <a className="pub-url" href={publishing.address(live.slug)} target="_blank" rel="noopener noreferrer">Your page is up: {live.slug}</a>
      {asking || takingDown === "working" ? (
        <>
          <span className="pub-note">Visitors will find nothing there. Your draft stays.</span>
          <button type="button" className="btn" data-testid="take-down-yes" disabled={takingDown === "working"} onClick={() => { setAsking(false); void publishing.takeDown(); }}>{takingDown === "working" ? "Taking it down…" : "Take it down"}</button>
          {takingDown === "working" ? null : <button type="button" className="link-btn" onClick={() => setAsking(false)}>Keep it up</button>}
        </>
      ) : <button type="button" className="link-btn" data-testid="take-down" onClick={() => setAsking(true)}>Take my page down</button>}
      {takingDown === "refused" || takingDown === "uncertain" ? <span className="pub-note" role="alert" data-testid="take-down-problem">Your page may still be up. Try again.</span> : null}
    </div>
  );
}
