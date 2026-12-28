"use client";

/**
 * The explicit choice after a draft was changed somewhere else.
 *
 * Nothing is decided for the athlete: while this shows, nothing more is sent, what was typed is kept, and the two
 * buttons say what each does to it. The choice itself is the adapter's `resolveConflict`.
 */

import type { ConflictChoice, ConflictOutcome } from "@/lib/studio-draft-adapter";

const OUTCOME_WORDS: Record<ConflictOutcome, string> = {
  resolved: "Done. The page now shows the draft as saved.",
  "nothing-to-resolve": "There was nothing to resolve.",
  "not-loaded": "The newer draft could not be read yet. Your choice is kept; try again when the connection is back.",
  cancelled: "Signed out or switched account first, so nothing was changed or sent.",
};

export function ConflictBanner({ busy, outcome, onChoose }: { busy: boolean; outcome: ConflictOutcome | null; onChoose: (choice: ConflictChoice) => void }) {
  return (
    <section className="conflict" role="alertdialog" aria-labelledby="conflict-title" aria-describedby="conflict-body" data-testid="conflict">
      <h2 id="conflict-title">Your page changed in another tab</h2>
      <p id="conflict-body">
        Saving is paused here so nothing gets overwritten. Pick the version to keep.
      </p>
      <div className="conflict-choices">
        <button type="button" className="btn" disabled={busy} onClick={() => onChoose("mine")}>
          Keep what I typed here
          <small>Your changes go on top. Anything you didn’t touch keeps the other tab’s edits.</small>
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => onChoose("theirs")}>
          Use the other version
          <small>What you typed in this tab is dropped.</small>
        </button>
      </div>
      <p className="conflict-result" role="status" aria-live="polite">{busy ? "Loading the newer draft…" : outcome ? OUTCOME_WORDS[outcome] : ""}</p>
    </section>
  );
}
