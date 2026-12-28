/**
 * What the Studio says about saving, from what the autosave controller knows.
 *
 * Pure.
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
import type { DraftView } from "@/lib/draft-editor";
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
  /** The short top-bar status (monospace in the Studio). One phrase, never a sentence. */
  text: string;
  /**
   * The heading when the status stands in for the whole Studio (the cover shown while nothing may be shown). Equal to
   * `text` for every state that is not a cover. Sentences belong in `detail`, in the normal interface font.
   */
  title: string;
  /** For the signed-out cover only: the sign-in button's words. "Sign in again" when a session ended under an open draft. */
  signInLabel?: "Sign in" | "Sign in again";
  /** A few words, for a small status line. Never says "saved" unless the kind is "saved". */
  short: string;
  detail: string;
  /** True only for a draft the backend confirmed. False for every other kind, and for a mock. */
  confirmed: boolean;
  mock: boolean;
  actions: StudioSaveAction[];
  /** Studio names of fields that are waiting, refused or unconfirmed. */
  pending: string[];
  /**
   * Studio names of fields a check NAMED as refused (the draft's own checks, or a violation the database reported by field),
   * as typed and kept, so it can be said beside that one field. Empty for every failure that is not named per field (offline,
   * signed out, a save that got no answer, a database refusal that named nothing): those are general, and no field is blamed.
   */
  refused: string[];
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
  invalid: "Didn’t save",
  "signed-out": "Signed out",
  "not-invited": "Not invited yet",
  "not-eligible": "Can't save here",
  "account-changed": "Other account",
  offline: "Didn’t save",
  "not-confirmed": "Didn’t save",
  "not-available": "Can't save here",
  "no-draft": "No draft",
  closed: "Not saving",
};

function shortOf(kind: StudioSaveKind, mock: boolean, notStored: number): string {
  if (kind !== "saved") return SHORT[kind];
  const base = mock ? "Saved (mock)" : SHORT.saved;
  return notStored > 0 ? `${base} · ${notStored} not stored` : base;
}

/** The top-bar phrase for a save that did not go through. The reason is the status's `detail`, which is never left out. */
const FAILED = "Some changes didn’t save";

const names = (fields: Iterable<string>) => [...new Set([...fields].map(studioNameOf))].sort();

export function toStudioStatus(
  snapshot: AutosaveSnapshot | null,
  options: { notStored?: string[]; mock?: boolean; noDraft?: boolean; issues?: string[] } = {}
): StudioSaveStatus {
  const notStored = options.notStored ?? [];
  const issues = options.issues ?? [];
  const mock = options.mock ?? false;
  let refused: string[] = [];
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
    title: text,
    short: shortOf(kind, mock, kind === "saved" ? notStored.length : 0),
    detail,
    confirmed: confirmed && !mock,
    mock,
    actions,
    pending,
    refused,
    notStored,
    issues,
  });

  if (options.noDraft) {
    return make("no-draft", "error", "No draft yet", "There is no private draft to save into, and this build cannot create one.");
  }
  if (!snapshot) return make("saving", "saving", "Saving…", "Opening your draft.");

  // A field is named only when a check named it (`problems`: the draft's own checks, or a violation the database reported by
  // field). `held` alone is not enough: when the database refuses a save without naming a field, everything that was sent is
  // set aside as held, and blaming each of those fields would be a guess.
  refused = names(snapshot.problems.map((problem) => problem.field)).filter((name) => !name.includes(".") && name !== "design");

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
      FAILED,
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
        "Changed in another tab",
        "Saving is paused here so nothing gets overwritten. Your edits are kept until you pick the version to keep.",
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
        FAILED,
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

/** "Some changes didn’t save" only when something is actually waiting: with nothing waiting, nothing failed to save. */
const failedText = (pending: string[]) => (pending.length > 0 ? FAILED : "Couldn’t reach the server");

/** The cover heading and sign-in button for a session that ended under an open draft. The top bar still says "Signed out". */
const SESSION_ENDED_TITLE = "You’ve been signed out";
const withTitle = (status: StudioSaveStatus, title: string, signInLabel: StudioSaveStatus["signInLabel"]): StudioSaveStatus => ({ ...status, title, signInLabel });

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
      return withTitle(make("signed-out", "error", "Signed out", pending.length > 0 ? `Sign in again as the same account to keep saving. ${kept}` : "Nothing was waiting to be saved. Sign in again to keep editing.", ["recheck"], pending), SESSION_ENDED_TITLE, "Sign in again");
    case "account-changed":
      // Nothing of the other account's work is promised or described.
      return make("account-changed", "error", "Another account is signed in", "Nothing from the previous session is shown here. Sign in as that account to continue with its draft.", ["recheck"], []);
    case "not-eligible":
      return snapshot.participation === "not_invited"
        ? make("not-invited", "error", "Not invited yet", `This account has not been invited to the pilot, so drafts cannot be saved. ${kept}`, ["retry"], pending)
        : make("not-eligible", "error", "Can't save to this account", `This account may not save drafts (${snapshot.participation ?? "status unknown"}). ${kept}`, ["retry"], pending);
    case "offline":
      return make("offline", "error", failedText(pending), `The server could not be reached. ${kept}`, ["retry"], pending);
    case "not-available":
      return make("not-available", "error", failedText(pending), `Draft saving is not available on this server. ${kept}`, ["retry"], pending);
    case "not-confirmed":
      return make("not-confirmed", "error", failedText(pending), `A save got no answer and is not there. It is not sent again unless you choose to. ${kept}`, ["retry"], pending);
    default:
      return make("offline", "error", failedText(pending), kept, ["retry"], pending);
  }
}

/**
 * What the Studio says about a whole editor view (draft-editor.ts), not only about a loaded draft's autosave:
 * opening, signed out, another account, no draft, and the B2 rule that "saved" is never said while an earlier save
 * from this tab may still be stored (`earlierSaveUnconfirmed`).
 *
 * Nothing private is in a hidden or empty status: no field names, no values, only what is true about the sign-in.
 */
/**
 * Why nothing is shown, when it is "signed out", so the words never promise more than the state holds:
 *   - null: nothing was ever open here (a first visit, or a page reload). Nothing is kept.
 *   - "session": the session ended under an open draft (it expired, or was ended elsewhere). `kept` is true only if
 *     something was waiting that this tab still holds (unsaved edits, or fields a draft cannot hold), for the same account.
 *   - "deliberate": the athlete signed out. Everything of the draft was cleared; `discarded` is true when unsaved changes
 *     were thrown away to do it.
 */
export type SignedOutInfo = { reason: "session"; kept: boolean } | { reason: "deliberate"; discarded: boolean } | { reason: "account" } | null;

/**
 * The words for a signed-out Studio. `text` is the top bar's ("Signed out", always); `title` is the cover's heading;
 * `detail` is the sentence under it; `signInLabel` is the sign-in button's. Every claim is only as strong as the state:
 * "still here" is said only when this tab really holds the work (`kept`), and "discarded" only when it was thrown away.
 */
export function signedOutWords(ended: SignedOutInfo): { text: string; title: string; detail: string; signInLabel: "Sign in" | "Sign in again" } {
  if (ended?.reason === "deliberate") {
    return {
      text: "Signed out",
      title: "You’re signed out",
      detail: ended.discarded
        ? "Your unsaved changes were discarded. Nothing of your draft is kept in this tab."
        : "Nothing of your draft is kept in this tab.",
      signInLabel: "Sign in",
    };
  }
  if (ended?.reason === "session") {
    return {
      text: "Signed out",
      title: SESSION_ENDED_TITLE,
      detail: ended.kept
        ? "Sign in again with the same account to keep editing. Your changes are still here, as long as you don’t close or reload this page."
        : "Sign in again to keep editing your page.",
      signInLabel: "Sign in again",
    };
  }
  return { text: "Signed out", title: "Sign in to edit your page", detail: "Your Studio opens after you sign in.", signInLabel: "Sign in" };
}

export function toStudioStatusForView(
  view: DraftView,
  options: { notStored?: string[]; mock?: boolean; issues?: string[]; ended?: SignedOutInfo } = {}
): StudioSaveStatus {
  const mock = options.mock ?? false;
  const quiet = { mock };
  const blank = (kind: StudioSaveKind, studioState: StudioSaveStatus["studioState"], text: string, detail: string, actions: StudioSaveAction[] = []): StudioSaveStatus => ({
    kind,
    studioState,
    text,
    title: text,
    short: SHORT[kind],
    detail,
    confirmed: false,
    mock,
    actions,
    pending: [],
    refused: [],
    notStored: [],
    issues: [],
  });
  switch (view.status) {
    case "loading":
      return { ...blank("saving", "saving", "Saving…", "Opening your draft."), short: "Opening…" };
    case "signed-out": {
      const words = signedOutWords(options.ended ?? null);
      return { ...blank("signed-out", "error", words.text, words.detail, ["recheck"]), title: words.title, signInLabel: words.signInLabel };
    }
    case "account-changed":
      // Says nothing of the other account's work, kept or not: whoever is signed in now must not learn it.
      return blank("account-changed", "error", "Another account is signed in", "Nothing from the previous session is shown here. Sign in as that account to continue with its draft.", ["recheck"]);
    case "unavailable":
      return { ...blank("offline", "error", "Couldn’t open your draft", "The server could not be reached.", ["retry"]), short: "Couldn’t open" };
    case "no-draft": {
      if (view.participation === "not_invited") return blank("not-invited", "error", "Not invited yet", "This account has not been invited to the pilot, so no draft can be made.");
      // The database's own answer decides which step this is: nothing here is a guess from the browser.
      if (view.participation === "absent") return blank("no-draft", "error", "One step first", "Confirm you’re 18 or older to start your page.");
      if (view.participation === "adult_approved") return blank("no-draft", "error", "Start your page", "Your account is ready. Add your name, sport and a link name to start your private draft.");
      return toStudioStatus(null, { noDraft: true, ...quiet });
    }
    case "creating":
      return { ...blank("saving", "saving", "Saving…", "Making your draft."), short: "Making your draft…" };
    case "create-unconfirmed":
      return blank("not-confirmed", "error", "Not sure your draft was made", "The answer never arrived. Check again before making another.");
    case "draft-exists":
      return blank("no-draft", "error", "A draft is already there", "A draft exists that differs from what was typed. Nothing typed was stored.");
    case "ready": {
      const status = toStudioStatus(view.save, { ...options, ...quiet });
      if (status.kind === "saved" && view.earlierSaveUnconfirmed) {
        return {
          ...status,
          kind: "checking",
          studioState: "error",
          text: "An earlier save may not be stored",
          short: SHORT.checking,
          detail: "A save from this tab got no answer. The draft shown may not be the latest. Nothing is called saved until that is settled.",
          confirmed: false,
        };
      }
      return status;
    }
  }
}
