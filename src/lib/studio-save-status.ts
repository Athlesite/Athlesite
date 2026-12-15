/**
 * What the Studio says about saving, from what the autosave controller knows.
 *
 * NOT CONNECTED. Pure.
 *
 * The Studio has three states: saving, saved, error. A real draft has more, and they must
 * not be flattened into "saved". The rules here:
 *   - `studioState` is "saved" ONLY when nothing is waiting, nothing is unconfirmed, nothing
 *     was refused and nothing is blocked. Everything else is "saving" (still moving) or
 *     "error" (will not move without the athlete).
 *   - `text` is the headline, in the Studio's own words where it has them.
 *   - `mock` marks a stand-in backend, and the text then says so. A mock save is never
 *     described as stored on a server.
 *   - `notStored` lists Studio fields with nowhere to be saved. They are said out loud
 *     whenever the status is "saved", so "saved" never means more than it does.
 */

import type { AutosaveSnapshot } from "@/lib/draft-autosave";
import { studioNameOf } from "@/lib/studio-draft-mapping";

export type StudioSaveKind =
  | "saved"
  | "unsaved"
  | "saving"
  | "checking"
  | "conflict"
  | "invalid"
  | "signed-out"
  | "not-invited"
  | "not-eligible"
  | "account-changed"
  | "offline"
  | "not-confirmed"
  | "not-available"
  | "no-draft"
  | "closed";

/** What the athlete can do about it. Never automatic. */
export type StudioSaveAction = "retry" | "recheck" | "resolve-conflict";

export type StudioSaveStatus = {
  kind: StudioSaveKind;
  /** For the Studio's own three-state status line. */
  studioState: "saving" | "saved" | "error";
  text: string;
  /** A few words, for a small status line. Never says "saved" unless the kind is "saved". */
  short: string;
  detail: string;
  /** True only for a draft the backend confirmed. False for every other kind, and for a mock. */
  confirmed: boolean;
  mock: boolean;
  actions: StudioSaveAction[];
  /** Studio names of fields that are waiting, refused or unconfirmed. */
  pending: string[];
  /** Studio fields that have nowhere to be saved yet. */
  notStored: string[];
  /** Problems found before sending, one sentence each, e.g. a film link that is not https. */
  issues: string[];
};

const SHORT: Record<StudioSaveKind, string> = {
  saved: "Draft saved",
  unsaved: "Unsaved changes",
  saving: "Saving…",
  checking: "Checking last save…",
  conflict: "Changed elsewhere",
  invalid: "Some changes refused",
  "signed-out": "Signed out",
  "not-invited": "Not invited yet",
  "not-eligible": "Can't save here",
  "account-changed": "Other account",
  offline: "Couldn't save",
  "not-confirmed": "Last save not found",
  "not-available": "Can't save here",
  "no-draft": "No draft",
  closed: "Not saving",
};

function shortOf(kind: StudioSaveKind, mock: boolean, notStored: number): string {
  if (kind !== "saved") return SHORT[kind];
  const base = mock ? "Saved (mock)" : SHORT.saved;
  return notStored > 0 ? `${base} · ${notStored} not stored` : base;
}

const names = (fields: Iterable<string>) => [...new Set([...fields].map(studioNameOf))].sort();

export function toStudioStatus(
  snapshot: AutosaveSnapshot | null,
  options: { notStored?: string[]; mock?: boolean; noDraft?: boolean; issues?: string[] } = {}
): StudioSaveStatus {
  const notStored = options.notStored ?? [];
  const issues = options.issues ?? [];
  const mock = options.mock ?? false;
  const where = mock ? " (mock: not on a server)" : "";

  const make = (
    kind: StudioSaveKind,
    studioState: StudioSaveStatus["studioState"],
    text: string,
    detail: string,
    actions: StudioSaveAction[] = [],
    pending: string[] = [],
    confirmed = false
  ): StudioSaveStatus => ({
    kind,
    studioState,
    text,
    short: shortOf(kind, mock, kind === "saved" ? notStored.length : 0),
    detail,
    confirmed: confirmed && !mock,
    mock,
    actions,
    pending,
    notStored,
    issues,
  });

  if (options.noDraft) {
    return make("no-draft", "error", "No draft yet", "There is no private draft to save into, and this build cannot create one.");
  }
  if (!snapshot) return make("saving", "saving", "Saving…", "Opening your draft.");

  const pending = names([
    ...Object.keys(snapshot.unsaved),
    ...Object.keys(snapshot.held),
    ...snapshot.unconfirmed,
  ]);
  const edits = pending.length === 1 ? "1 change is" : `${pending.length} changes are`;

  // A problem the athlete has to fix is never "saved" or "unsaved", whatever else is going on.
  if (issues.length > 0 && ["saved", "unsaved", "invalid"].includes(snapshot.phase)) {
    return make(
      "invalid",
      "error",
      "Some changes refused",
      `These are kept here and not saved: ${issues.join(" ")} Fix them to save.`,
      [],
      pending
    );
  }

  switch (snapshot.phase) {
    case "closed":
      return make("closed", "error", "Not saving", "This editor has been closed.", [], pending);
    case "conflict":
      return make(
        "conflict",
        "error",
        "Changed elsewhere",
        "This draft was changed somewhere else, so nothing more is sent from here. Your edits are kept. Choose whose version to keep.",
        ["resolve-conflict"],
        pending
      );
    case "uncertain":
      return make(
        "checking",
        "error",
        "Not sure your last change saved",
        "The answer never arrived. Checking what is stored; nothing is sent again until that is known. Your edits are kept.",
        [],
        pending
      );
    case "saving":
      return make("saving", "saving", "Saving…", `Sending ${edits} on its way.`, [], pending);
    case "blocked":
      return blockedStatus(snapshot, pending, make);
    case "invalid":
      return make(
        "invalid",
        "error",
        "Some changes weren't accepted",
        `Not accepted, and kept here: ${names([...Object.keys(snapshot.held), ...snapshot.problems.map((p) => p.field)]).join(", ") || "see the fields"}. Change them to save.`,
        [],
        pending
      );
    case "unsaved":
      return make("unsaved", "saving", "Unsaved changes", `${edits} waiting to be saved.`, [], pending);
    case "saved":
    default: {
      const rest = notStored.length
        ? ` ${notStored.length} Studio field${notStored.length === 1 ? " has" : "s have"} nowhere to be saved yet: ${notStored.join(", ")}.`
        : "";
      // The recruiting status "committed" is the one value that has a field but cannot be stored.
      const committed = notStored.some((name) => name.startsWith("recruitingStatus"))
        ? " The recruiting status \"committed\" cannot be saved yet. It stays here, and the saved draft keeps its earlier status."
        : "";
      return make("saved", "saved", notStored.length ? `Draft saved${where}, with exceptions` : `Draft saved${where}`, `Everything this draft can hold is saved.${rest}${committed}`, [], [], true);
    }
  }
}

function blockedStatus(
  snapshot: AutosaveSnapshot,
  pending: string[],
  make: (
    kind: StudioSaveKind,
    studioState: StudioSaveStatus["studioState"],
    text: string,
    detail: string,
    actions?: StudioSaveAction[],
    pending?: string[],
    confirmed?: boolean
  ) => StudioSaveStatus
): StudioSaveStatus {
  const kept = "Your edits are kept in this tab's memory, and nothing is sent.";
  switch (snapshot.blocked) {
    case "signed-out":
      return make("signed-out", "error", "Signed out", `Sign in again to keep saving. ${kept}`, ["recheck"], pending);
    case "account-changed":
      return make("account-changed", "error", "Another account is signed in", `${kept} Sign back in as the owner of this draft to continue.`, ["recheck"], pending);
    case "not-eligible":
      return snapshot.participation === "not_invited"
        ? make("not-invited", "error", "Not invited yet", `This account has not been invited to the pilot, so drafts cannot be saved. ${kept}`, ["retry"], pending)
        : make("not-eligible", "error", "Can't save to this account", `This account may not save drafts (${snapshot.participation ?? "status unknown"}). ${kept}`, ["retry"], pending);
    case "offline":
      return make("offline", "error", "Couldn't save your draft", `The server could not be reached. ${kept}`, ["retry"], pending);
    case "not-available":
      return make("not-available", "error", "Couldn't save your draft", `Draft saving is not available on this server. ${kept}`, ["retry"], pending);
    case "not-confirmed":
      return make("not-confirmed", "error", "Last save not found", `A save got no answer and is not there. It is not sent again unless you choose to. ${kept}`, ["retry"], pending);
    default:
      return make("offline", "error", "Couldn't save your draft", kept, ["retry"], pending);
  }
}
