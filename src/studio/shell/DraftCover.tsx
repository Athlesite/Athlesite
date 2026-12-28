"use client";

/**
 * What stands where the Studio would be while nothing of a draft may be shown: opening it, signed out, another
 * account signed in, the server out of reach, no draft, not invited.
 *
 * It holds no private data and is given none: only the status's own words. The Studio's page and tools are not
 * rendered while it is up, so the previous account's draft is not in the page at all (not merely covered).
 */

import type { StudioSaveStatus } from "@/lib/studio-save-status";
import { usePlace } from "@/studio/shell/place";

export function DraftCover({ status, onAction, children }: { status: StudioSaveStatus; onAction: (action: "retry" | "recheck") => void; children?: React.ReactNode }) {
  const place = usePlace();
  const opening = status.kind === "saving";
  return (
    <section className="draft-cover" data-testid="draft-cover" data-kind={status.kind} role={opening ? "status" : "alert"} aria-live={opening ? "polite" : "assertive"}>
      <h1>{status.title}</h1>
      <p>{status.detail}</p>
      {status.actions.includes("recheck") ? <button type="button" className="btn" onClick={() => onAction("recheck")}>Check who is signed in</button> : null}
      {status.actions.includes("retry") ? <button type="button" className="btn" onClick={() => onAction("retry")}>Try again</button> : null}
      {children}
      {place === "lab" ? <p className="draft-cover-note">Mock backend: nothing here is stored on a server.</p> : null}
    </section>
  );
}
