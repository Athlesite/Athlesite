/**
 * What the Studio's save line, details and warnings say when it is connected to a draft adapter. Pure.
 *
 *
 * The adapter's status is the truth: "saved" is said only for a draft the (mock) backend confirmed, and always
 * with the mock label. This only shapes it for the shell: one line, a longer explanation, and what leaving the page
 * would lose. Fields a draft cannot hold are listed apart from what is saved, in every state, so "saved" is never
 * read as covering them.
 */

import type { StudioAdapterView } from "@/lib/studio-draft-adapter";
import type { SaveReport } from "@/studio/shell/model";

export function connectedReport(view: StudioAdapterView, hasUnsavedWork: boolean): SaveReport {
  const status = view.status;
  const lines = [status.detail];
  if (status.pending.length > 0) lines.push(`Waiting to be saved: ${status.pending.join(", ")}.`);
  // Said in every state that shows the page: what has nowhere to be saved is kept here and nowhere else.
  if (status.notStored.length > 0 && status.kind !== "saved") {
    lines.push(`Kept here only, not saved: ${status.notStored.join(", ")}.`);
  }
  if (status.issues.length > 0) lines.push(`Needs fixing before it can be saved: ${status.issues.join(" ")}`);
  const cannotSave = status.notStored;
  return {
    state: status.studioState,
    // The shell offers its own retry buttons from the status's actions; this field belongs to the unconnected mock.
    problem: null,
    pending: status.pending,
    cannotSave,
    needsFixing: status.issues,
    unsavedCount: (hasUnsavedWork ? 1 : 0) + cannotSave.length + status.issues.length,
    text: status.text,
    detail: lines.join(" "),
  };
}
