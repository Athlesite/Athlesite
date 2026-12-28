/**
 * The signed-in athlete's draft, loaded and autosaving: everything an editor needs apart
 * from its screens. `use-draft-editor.ts` is the React wrapper.
 *
 * Used by the Studio, which the app shows only while its pilot switch is on (studio-pilot.ts; off by default).
 *
 * What it keeps to:
 *   - one draft and one autosave controller at a time, for the account it was loaded for;
 *   - a draft is shown only while that account is the one signed in, and is hidden as
 *     soon as a sign-in report or a save says otherwise;
 *   - signing out hides the draft and keeps its edits IN MEMORY, for the same account coming
 *     back. Nothing is written to browser storage;
 *   - once ANOTHER account is verified (reported, or found by a current check), everything of
 *     every other account is dropped from memory, unsaved edits included, and the new account's
 *     draft is loaded. Isolation outranks keeping unsaved edits (B1, editor-identity.md);
 *   - `edit`, `flush` and `retry` belong to the draft they came with. Called after it is
 *     gone, they do nothing, so a late input handler cannot write into the next draft;
 *   - with no draft, what is typed is kept for that account and `create` sends it once
 *     (draft-create.ts). An unknown outcome is read back, never sent again unasked;
 *   - typed input is dropped only when the stored draft holds it, or when `open` or
 *     leaving drops it. A draft found that does not is shown as "draft-exists".
 *
 * `stop`, a reload and any observed switch withdraw a create or save that has not yet left
 * (draft-identity.ts): it is never sent. One already sent cannot be taken back; its answer is
 * ignored or read back, and each request has a time limit. A withdrawn create keeps its
 * input, and the next editor for the same account that may claim it (one without input of
 * its own) shows it with "not-sent", or "not-confirmed" if an earlier attempt's outcome is
 * still unknown.
 *
 * Who is signed in is kept in ONE place, draft-identity.ts. Every sign-in check made by any
 * layer for this editor (loads, saves, read-backs, creates, rechecks), current or not, and
 * every sign-in report, is an observation there. Nothing private is shown, and no input is
 * taken, unless the latest observation is the account the browser last reported. That gate
 * is in `view`, `open` and `formOpen`; the checks below each layer makes for itself stay as
 * they were, and decide what is SENT.
 */

import { createAutosave, type AutosaveOptions, type AutosaveSnapshot } from "@/lib/draft-autosave";
import { parseReportId } from "@/lib/draft-boundary";
import {
  fetchDraft,
  lookUpDraftParticipation,
  openDraftSession,
  said,
  type DraftBackend,
  type DraftParticipationStatus,
} from "@/lib/draft-client";
import {
  checkedNoDraft,
  draftFound,
  type Creation,
  holds,
  seen,
  startCreation,
  unchanged,
  tabCreations,
  taken,
  type CreationOutcome,
  type Creations,
} from "@/lib/draft-create";
import { DRAFT_FIELD_NAMES, type DraftFields, type DraftViolation } from "@/lib/draft-fields";
import { sharedIdentity } from "@/lib/draft-identity";
import { createClient } from "@/lib/supabase/client";

/** Who is signed in, as the browser has it. Every request still checks for itself. */
export type DraftAuth = {
  /** Reports the current account, then each change. Returns the way to stop. */
  subscribe(listener: (userId: string | null) => void): () => void;
};

type AuthClient = {
  auth: {
    onAuthStateChange(callback: (event: string, session: { user?: { id: string } | null } | null) => void): {
      data: { subscription: { unsubscribe(): void } };
    };
  };
};

export function supabaseDraftAuth(client: AuthClient = createClient() as unknown as AuthClient): DraftAuth {
  return {
    subscribe(listener) {
      // Passed on at once, so nothing of the account before stays usable. The listener
      // must not call back into the library from here, which can deadlock it.
      // A session naming no valid account (a malformed id) is reported as nobody: hidden, nothing dropped (B2 review 13).
      const { data } = client.auth.onAuthStateChange((_event, session) => listener(parseReportId(session?.user?.id)));
      return () => data.subscription.unsubscribe();
    },
  };
}

/**
 * One subscription to a sign-in source for the whole tab, handed out to every editor (B2 review 2). The source
 * tells each of its subscribers in turn; if a subscriber's reaction sets off a newer report, the older one used
 * to reach the remaining editors AFTER the newer one and win. Here a newer report stops the delivery of an older
 * one: every editor ends on the newest word. An editor that subscribes late is told the latest report.
 */
/**
 * A deep copy, so a screen and the editor never share a nested value (B2 review 8: a list changed in place by
 * the screen used to change the stored baseline it is compared with, and the save was skipped). Field values are
 * JSON. If something inside cannot be copied (a function in a refused value, say), every list and plain object around
 * it is still copied, one by one, and only that thing is passed on as it is (validation refuses it): one such value
 * can no longer leave the whole snapshot shared (B2 review 10).
 */
function detached<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return copiedApart(value, new Map()) as T;
  }
}
function copiedApart(value: unknown, copies: Map<object, unknown>): unknown {
  if (typeof value !== "object" || value === null) return value;
  const known = copies.get(value);
  if (known !== undefined) return known;
  const plain = Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null;
  if (!plain) {
    try {
      return structuredClone(value);
    } catch {
      return value;
    }
  }
  // A list keeps its length and its holes, so validation sees what it would have seen (B2 review 11: a list of holes
  // used to become an empty list, which is valid and clears the stored links).
  const copy: Record<string, unknown> | unknown[] = Array.isArray(value) ? new Array<unknown>(value.length) : {};
  copies.set(value, copy);
  for (const name of Object.keys(value)) {
    Object.defineProperty(copy, name, {
      value: copiedApart((value as Record<string, unknown>)[name], copies),
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  return copy;
}

const tabAuths = new WeakMap<DraftAuth, DraftAuth & { interrupt(): void }>();
export function tabAuth(source: DraftAuth): DraftAuth & { interrupt(): void } {
  const known = tabAuths.get(source);
  if (known) return known;
  const listeners = new Set<(userId: string | null) => void>();
  let stopSource: (() => void) | null = null;
  /** The subscription to the source now, set BEFORE the source is asked, so a source that reports at once, into an
   * editor that mounts another, never gets a second subscription (B2 review 8). */
  let live: object | null = null;
  let reported = false;
  let latest: string | null = null;
  let generation = 0;
  const deliver = (userId: string | null) => {
    generation += 1;
    const mine = generation;
    reported = true;
    latest = userId;
    for (const listener of [...listeners]) {
      if (generation !== mine) return; // a newer report is being (or has been) delivered: this one is old
      if (listeners.has(listener)) listener(userId);
    }
  };
  const shared: DraftAuth & { interrupt(): void } = {
    /**
     * A report being delivered right now stops reaching the editors it has not reached yet (a confirmed sign-out
     * made in reply to it, B2 review 6). The next report from the source reaches everyone.
     */
    interrupt() {
      generation += 1;
      // Nor is the report replayed to an editor mounted afterwards: it is from before the sign-out (B2 review 7).
      // The next report from the source decides.
      reported = false;
    },
    subscribe(listener) {
      listeners.add(listener);
      if (!live) {
        const mine = (live = {});
        const stop = source.subscribe(deliver); // while any editor listens
        // Every editor gone while the source was being asked: let go of it at once.
        if (live !== mine) stop();
        else stopSource = stop;
      } else if (reported) {
        const at = generation;
        // As the source would: the current account, then each change. Not if something newer came first.
        queueMicrotask(() => {
          if (listeners.has(listener) && generation === at) listener(latest);
        });
      }
      return () => {
        listeners.delete(listener);
        // The last editor gone: the source is let go (a stopped editor listens to nothing), and the next
        // subscriber starts afresh with the source's own first report.
        if (listeners.size === 0 && live) {
          const stop = stopSource;
          stopSource = null;
          live = null;
          reported = false;
          generation += 1;
          stop?.();
        }
      };
    },
  };
  tabAuths.set(source, shared);
  return shared;
}

let defaultAuth: DraftAuth | undefined;
/** The tab's one sign-in source for the app (see `tabAuth`). Made on first use, in the browser. */
export function tabDraftAuth(make: () => DraftAuth = () => supabaseDraftAuth()): DraftAuth {
  return (defaultAuth ??= make());
}

export type ReadyDraft = {
  status: "ready";
  /** Changes with each loaded draft. Key form fields by it. */
  draftKey: number;
  /**
   * The stored draft this tab last loaded or saved: which one, and at what revision. It holds `fields` only while
   * nothing is waiting (`save.phase` is "saved"). Another tab may have stored a newer one since; only the database knows,
   * and it compares the revision it is sent.
   */
  stored: { draftId: string; revision: number };
  /** The draft with every accepted edit. */
  fields: DraftFields;
  /**
   * What inputs should show: `fields`, with refused input over it. Refused design controls
   * are partial, so they are only in `save.held`.
   */
  values: Record<keyof DraftFields, unknown>;
  save: AutosaveSnapshot;
  /**
   * An earlier save from this tab (one whose editor was reloaded or stopped, say) may still be stored. Never say
   * "saved" while this is true: the draft shown may not be the latest (B2 review 9).
   */
  earlierSaveUnconfirmed: boolean;
  edit(changes: Record<string, unknown>): void;
  /**
   * Sends what is waiting, before leaving the editor. False if something typed is still
   * not known to be stored: leaving then loses it.
   */
  flush(): Promise<boolean>;
  /** The athlete asked to try again. */
  retry(): Promise<void>;
};

/** Why the last `create` made no draft. What was typed is still in `entered`. */
export type CreateProblem =
  | { kind: "invalid"; violations: DraftViolation[] }
  | { kind: "username-taken" }
  | { kind: "not-eligible" }
  /** Nothing was sent. */
  | { kind: "offline" }
  | { kind: "not-available" }
  /** It was sent, no answer came, and no draft is there. Creating again is safe. */
  | { kind: "not-confirmed" }
  /** It was withdrawn before it left (the editor was left, reloaded, or the account changed). Nothing was sent. */
  | { kind: "not-sent" };

export type NoDraft = {
  status: "no-draft";
  /** Why none can be made, for instance `not_invited`. */
  participation: DraftParticipationStatus | null;
  /** False where `participation` rules it out. The database decides either way. */
  canCreate: boolean;
  entered: Partial<DraftFields>;
  problem: CreateProblem | null;
  /** Keeps what is typed, by field. Nothing is sent. `design_settings` is replaced whole. */
  edit(changes: Partial<DraftFields>): void;
  /** Sends `entered`, once. Also the retry after a problem. */
  create(): Promise<void>;
};

export type DraftView =
  | { status: "loading" }
  /**
   * `keepingChanges`: edits are held for when the same account returns. `recheck` is for a
   * draft hidden by what a save found, while the browser still reports its account: it
   * checks the sign-in and shows the draft again. After a reported sign-out or switch it
   * does nothing; the next report does.
   *
   * `keepingChanges` is true only when the account verified at the browser has unsaved work
   * of its own. A hidden view is shown when the sign-in no longer checks out (every finding of a
   * save, read or check updates the identity observer first), so in practice it is false: a
   * hidden view never tells anyone whether somebody else has unsaved work. Kept for
   * compatibility; an integrator should not rely on it being true.
   */
  | { status: "signed-out"; keepingChanges: boolean; recheck(): Promise<void> }
  | { status: "account-changed"; keepingChanges: boolean; recheck(): Promise<void> }
  | NoDraft
  | { status: "creating"; entered: Partial<DraftFields> }
  /** A create got no answer, and reading back failed too. `check` reads again. */
  | { status: "create-unconfirmed"; entered: Partial<DraftFields>; check(): Promise<void> }
  /** A draft is already there and differs from `entered`, which was not stored. */
  | { status: "draft-exists"; entered: Partial<DraftFields>; open(): void }
  | { status: "unavailable" }
  | ReadyDraft;

export type DraftEditorDeps = {
  backend: DraftBackend;
  auth: DraftAuth;
  autosave?: Omit<AutosaveOptions, "onChange">;
  /** Creates in flight, shared across the tab unless given. */
  creations?: Creations;
};

/**
 * What an in-app sign-out (or a deliberate switch of account) would leave behind, after trying to send it
 * (founder decision 1, B2):
 *   - "clean": everything typed is known to be stored; sign out.
 *   - "unsaved": something typed is not stored (offline, refused, a create not made). Offer Save/Retry
 *     (call again), Cancel sign-out, or Discard and sign out (`confirm({ discard: true })`).
 *   - "unconfirmed": a save or create was sent and its outcome is unknown. It is NOT saved until a read-back
 *     says so: the same three choices, worded as "may not be saved".
 *   - "not-verified": no account is verified at this browser now. Nothing is said about anyone's work. Still call
 *     `confirm()` before signing out (no work status shown): it clears whatever is kept in this tab, which would
 *     otherwise come back when the same account signs in again (B2 review 10). If it returns false, ask again.
 */
export type SignOutCheck = "clean" | "unsaved" | "unconfirmed" | "not-verified";

/**
 * One answer of `prepareSignOut`, and the only way to confirm it (B2 review 11: a confirmation not tied to its answer
 * let an old dialog for A confirm a later answer, or a wipe, for B).
 */
export type SignOutTicket = {
  check: SignOutCheck;
  /**
   * The athlete confirmed the sign-out: every private editing datum in this tab is cleared, for every editor and
   * account, and requests not yet sent are withdrawn. The editor then shows nothing private until the next sign-in
   * report. Call it BEFORE asking the auth library to sign out; if that fails, `reload` reads afresh.
   *
   * Without `discard` it first checks again, synchronously: if the account has anything unsaved or unconfirmed NOW
   * (typed since the answer "clean", say) it clears nothing and returns false. "Discard and sign out" passes
   * `{ discard: true }`. Returns true when cleared.
   *
   * ONE use, refused or not, and refused (clearing nothing) if this editor has asked again since, if the account in
   * force or reported changed at any time after the check began (another account took over in another tab, say), or if
   * the editor stopped. After a refusal, ask again with `prepareSignOut`.
   */
  confirm(options?: { discard?: boolean }): boolean;
};

export type DraftEditor = {
  view(): DraftView;
  /** Before an in-app sign-out or account switch: sends what is waiting for the VERIFIED account, then says what is left. */
  prepareSignOut(): Promise<SignOutTicket>;
  /**
   * Loads the signed-in account's draft afresh: after a conflict, a failed load, or to
   * move to the account now signed in. Discards unsaved edits.
   */
  reload(): void;
  /**
   * True while the verified account has something typed that is not known to be stored. False
   * for any other account, and while no account is verified: see `hasUnsavedWork` inside. (`flush`
   * answers the same question about leaving, for the account verified when it returns.)
   */
  hasUnsavedWork(): boolean;
  /**
   * As `ReadyDraft.flush`: false only while the VERIFIED account has work not known to be stored. While
   * nobody is verified it is true whatever is kept for a signed-out owner, so it reveals nothing (B1);
   * leaving then drops that kept work.
   */
  flush(): Promise<boolean>;
  /**
   * Checks who is signed in once, now. For when a sign-in report may have been missed, such as
   * the tab being shown again. Never throws.
   */
  verify(): Promise<void>;
  /** For good: stops listening, stops timers and drops what was not saved (this editor's; the tab's create records for the same account stay). */
  stop(): void;
};

type Loaded = {
  key: number;
  owner: string;
  session: ReturnType<typeof openDraftSession>;
  autosave: ReturnType<typeof createAutosave>;
};

/** What a dropped draft is left holding: nothing. Never used, since every action checks `loaded === draft` first. */
const DROPPED_SESSION = new Proxy({}, { get: () => { throw new Error("this draft was dropped"); } }) as Loaded["session"];
const DROPPED_AUTOSAVE = new Proxy({}, { get: () => { throw new Error("this draft was dropped"); } }) as Loaded["autosave"];

/** What there is to show while no draft is loaded. */
type Empty =
  | { status: "loading" | "unavailable" | "creating" | "draft-exists" | "create-unconfirmed" }
  | { status: "no-draft"; problem: CreateProblem | null };

/**
 * `onChange` can be called from inside the sign-in library's own callback, so it must not
 * call back into that library.
 */
export function createDraftEditor(deps: DraftEditorDeps, onChange: (view: DraftView) => void): DraftEditor {
  /** Undefined until the first report. */
  let userId: string | null | undefined;
  let loaded: Loaded | null = null;
  let empty: Empty = { status: "loading" };
  /** The account `empty` and `participation` belong to. Nothing of one is shown for another. */
  let emptyFor: string | null | undefined;
  let loads = 0;
  let loadTimer: ReturnType<typeof setTimeout> | undefined;
  let wake: (() => void) | undefined;
  /** Drops a load not yet started, and lets whoever awaits it go on. */
  const cancelWait = () => {
    clearTimeout(loadTimer);
    wake?.();
  };
  let stopped = false;
  /** Aborted when this turn is over (a reload, a switch, a stop), to withdraw a create still on its way. */
  let turnEnds = new AbortController();

  /** Every sign-in check for this editor goes through `backend`, and so is observed. */
  // ONE observer for the whole tab (scoped like the create records): a check made by an editor that
  // has since stopped still counts here, and every transition is applied once before any editor hears it.
  const tab = sharedIdentity(deps.creations ?? tabCreations, deps.backend, deps.auth);
  const identity = tab.observer;
  const unlisten = tab.listen({
    onChange: (next, before) => identityChanged(next, before),
    onAccountSeen: (account) => forgetAllBut(account),
    afterSeen: () => emit(),
    onSignOutGate: () => {
      if (!stopped) signingOut = true;
    },
    onSignOut: () => wipe(),
    afterSignOut: () => emit(),
    flushFor: (owner) => flushOwn(owner),
    leftBehind: (owner) => leftBehind(owner),
    // A save from any editor of the tab went out, or settled: "saved" and "may not be saved" are said again here too.
    onWritesChanged: () => emit(),
  });
  /** This editor's part of a sign-out check for `owner` (draft-identity.ts `prepareSignOut` asks every editor). */
  async function flushOwn(owner: string): Promise<void> {
    if (stopped) return;
    const draft = loaded;
    if (draft && draft.owner === owner && open(draft)) {
      // Save/Retry: a send that had stopped (offline, say) is tried again, not just flushed (B2 review).
      if (draft.autosave.snapshot().blocked === "offline") await draft.autosave.retry();
      else await draft.autosave.flush();
    }
  }
  function leftBehind(owner: string): "clean" | "unsaved" | "unconfirmed" {
    if (stopped) return "clean";
    const mineNow = loaded && loaded.owner === owner ? loaded : null;
    // A save already under way may still leave (its fields were captured before its sign-in check answered):
    // not clean, whatever the draft looks like now (B2 review 3).
    if (mineNow && mineNow.autosave.snapshot().phase === "saving") return "unconfirmed";
    // An unknown outcome is never "clean": it is not saved until a read-back says so.
    if (mineNow && (mineNow.session.unconfirmed().length > 0 || mineNow.session.state() === "uncertain")) return "unconfirmed";
    if (sent.has(owner)) return "unconfirmed";
    if (typed.has(owner)) return "unsaved";
    if (mineNow) {
      const { unsaved, held } = mineNow.session.outstanding();
      if (Object.keys(unsaved).length > 0 || Object.keys(held).length > 0) return "unsaved";
    }
    return "clean";
  }
  /** A confirmed sign-out cleared everything: nothing private is shown, and nothing is loaded, until the next report. */
  let signingOut = false;
  /** The latest `prepareSignOut` asked for, answered or not: only its handle may confirm. Null once one has. */
  let latestAsk: object | null = null;
  function wipe() {
    if (stopped) return;
    signingOut = true;
    loads += 1; // anything reading now belongs to before
    turnEnds.abort();
    turnEnds = new AbortController();
    cancelWait();
    reading = false;
    restoredWhileReading = false;
    drop();
    typed.clear();
    sent.clear();
    own.clear();
    discarded.clear();
    emptyFor = undefined;
    participation = null;
    show({ status: "loading" });
    // Shown by `afterSignOut`, once every editor of the tab has dropped.
  }
  /**
   * The next return of the owner came from outside the editor's own checks (a report, the athlete's recheck,
   * the tab shown again): the autosave's read-back schedule may start afresh. Set before the check that may
   * restore runs, because that restore happens inside it (B1 review 7).
   */
  /** The tab's outside-event count this editor has already used to renew (shared, so one editor's verify counts for all). */
  let renewedAt = 0;
  /** True while a sign-in report is being taken in. */
  let reporting = false;
  /**
   * Loads this editor starts by itself (a restore found while nothing is open, or once more after a read that
   * failed). Capped, so a flapping session with failing reads cannot keep two editors checking each other for
   * ever (B1 review 5); a report, `reload`, `verify` (the tab shown again) or a load that shows something
   * resets it.
   */
  let autoReloads = 0;
  const AUTO_RELOAD_LIMIT = 2;
  /** True while a load is reading. It shows fresh state by itself when it ends. */
  let reading = false;
  /** The account was found again while a load was reading: if that load ends without a draft or form, read again. */
  let restoredWhileReading = false;
  const backend = identity.backend;
  /** The latest observation is the account the browser last reported. */
  // A confirmed sign-out in progress counts as nobody verified: nothing is shown, counted or taken (B2 review).
  // And this editor's report is the tab's latest one (B2 review 10): an editor not yet told of a newer report never
  // shows the account before on its own word.
  const consistent = () =>
    !signingOut && userId !== undefined && userId !== null && identity.reportedNow() === userId && identity.who() === userId && !identity.cleanupPending();

  const creations = deps.creations ?? tabCreations;
  /** What each account typed where there was no draft yet. In memory only. */
  const typed = new Map<string, Partial<DraftFields>>();
  /** Accounts with a create sent, or possibly stored, that no read has settled. */
  const sent = new Set<string>();
  /** The create attempt this editor made itself, by account. */
  const own = new Map<string, { entry: Creation | undefined; attempts: number }>();
  /** Accounts whose input `open` dropped here, so none is taken back from the record. */
  const discarded = new Set<string>();
  let participation: DraftParticipationStatus | null = null;
  /** Changes with what is shown while no draft is loaded, so old actions go stale. */
  let step = 0;
  const show = (next: Empty) => {
    empty = next;
    step += 1;
  };
  const mayBeStored = (outcome: CreationOutcome) =>
    outcome.status === "created" || outcome.status === "exists" || outcome.status === "unknown";

  /** Work this account has not stored: typed create input, or edits of its own loaded draft. */
  const unsavedFor = (owner: string) => {
    if (typed.has(owner)) return true;
    // A save the tab sent for this account that may still be stored, whichever session sent it (B2 review 9).
    if (identity.writesUnsettled(owner)) return true;
    // The tab's create record for this account (input kept for a remount, a create out, an unknown outcome)
    // counts too, as it does for `prepareSignOut` (B2 review 5).
    const record = creations.get(owner);
    if (record && (record.running || record.unconfirmed || Object.keys(record.entered).length > 0)) return true;
    if (loaded?.owner !== owner) return false;
    // A save under way may still leave, even if the field was changed back meanwhile (B2 review 4).
    if (loaded.autosave.snapshot().phase === "saving") return true;
    const { unsaved, held } = loaded.session.outstanding();
    return [unsaved, held, loaded.session.unconfirmed()].some((kept) => Object.keys(kept).length > 0);
  };

  /**
   * Whether the account that is VERIFIED to be at the browser has work not yet stored. Nothing
   * is said about any other account's work, however it is asked (a hidden view, the tab-close
   * warning, `flush`): while the latest observation disagrees with the reported account, or
   * nobody is signed in, the answer is false. Work kept for another account is still kept in
   * memory for it; it is just not announced. See docs/proposals/editor-identity.md.
   */
  const hasUnsavedWork = () => userId != null && consistent() && unsavedFor(userId);

  /**
   * The answer `flush` gives: is there work the VERIFIED account would lose by leaving? Only that
   * account's work counts. While nobody is verified (hidden, signed out, an observation disagreeing) the
   * answer is "nothing to lose" whatever is kept, so it says nothing about anyone's work (B1 review: the
   * earlier tab-wide answer told a signed-out viewer whether the previous account had unsaved edits).
   * The cost: an app that leaves the editor while nobody is verified drops work kept for its owner.
   */
  const unsavedForLeaving = () => userId != null && consistent() && unsavedFor(userId);

  const mine = (draft: Loaded) => !stopped && loaded === draft && userId === draft.owner;
  /** Whether this draft may be shown and typed into now. */
  const open = (draft: Loaded) => {
    if (!mine(draft) || !consistent()) return false;
    const { blocked } = draft.autosave.snapshot();
    return blocked !== "signed-out" && blocked !== "account-changed";
  };

  /** `draft`, `turn` and `at` are what was hidden when the action was given out. */
  async function recheck(draft: Loaded | null, turn: number, at: number) {
    const stillHidden = () =>
      draft
        ? mine(draft) && !open(draft)
        : !stopped && !loaded && !consistent() && turn === loads && at === step;
    if (!stillHidden()) return;
    const owner = draft ? draft.owner : userId;
    identity.markOutside();
    // What the check finds is put in force by `identity` before this goes on. It acts only if
    // its answer is still the latest word, so a recheck that answers late reopens nothing.
    const who = await backend.signIn().catch(() => undefined);
    if (stopped || !owner || who?.userId !== owner || userId !== owner || identity.who() !== owner) return;
    if (draft) {
      // Hidden by what a save found, with nothing observed since: the check clears it.
      if (mine(draft) && !open(draft)) {
        draft.autosave.authChanged(owner, true);
        renewedAt = identity.outsideCount(); // this outside event is spent (B2 review 7)
      }
      return emit();
    }
    // Without a draft, a check that finds the account again has already read the form afresh.
    emit();
  }

  /**
   * Another account is VERIFIED at this browser (reported, or a current check the Auth server answered):
   * nothing private of any other account stays in this editor or in the tab's create records. The loaded
   * draft, its unsaved and refused edits, an unknown save outcome, typed create input: all dropped. Not for
   * "nobody" (a sign-out or a token blip keeps work in memory for the same account), and not for an
   * unverified stored session. Account isolation outranks keeping unsaved edits; the edits are lost, and
   * nothing ever says they were saved (docs/proposals/editor-identity.md, B1).
   */
  function forgetAllBut(account: string): boolean {
    if (stopped) return false;
    const hadOther = (loaded !== null && loaded.owner !== account) || [...typed.keys()].some((o) => o !== account);
    if (loaded && loaded.owner !== account) drop();
    for (const owner of [...typed.keys()]) if (owner !== account) typed.delete(owner);
    for (const owner of [...sent]) if (owner !== account) sent.delete(owner);
    for (const owner of [...own.keys()]) if (owner !== account) own.delete(owner);
    for (const owner of [...discarded]) if (owner !== account) discarded.delete(owner);
    let changed = hadOther;
    if (emptyFor !== undefined && emptyFor !== account) {
      changed = true;
      emptyFor = undefined;
      participation = null;
      show({ status: "loading" });
    }
    // The tab's create records are dropped by the shared observer itself (draft-identity.ts), before this.
    // Shown by `afterSeen`, once every editor of the tab has dropped.
    return changed;
  }

  /** The account in force changed. Applied wherever this editor is now, whatever found it. */
  function identityChanged(next: string | null, before: string | null | undefined) {
    if (stopped) return;
    // A create still on its way is withdrawn the moment anyone but the reported account is seen.
    if (next !== userId) {
      turnEnds.abort();
      turnEnds = new AbortController();
    }
    if (loaded) {
      const { blocked } = loaded.autosave.snapshot();
      const away = blocked === "signed-out" || blocked === "account-changed";
      // Stops sending at once. Back to the owner, while reported, sending resumes.
      if (next !== loaded.owner) loaded.autosave.authChanged(next);
      else if (away && userId === next) {
        loaded.autosave.authChanged(next, identity.outsideCount() !== renewedAt);
        renewedAt = identity.outsideCount();
      }
    }
    // Back to the reported account after being hidden, with no draft open: whatever was on
    // screen may be out of date, so it is read afresh. (Not for a report: that loads by itself.)
    // While a load is reading, it is left to finish (its own checks would otherwise restart it
    // again and again); if it then ends on "could not be read", it is read once more.
    if (!reporting && !signingOut && before !== undefined && next !== null && next === userId && !loaded) {
      if (reading) restoredWhileReading = true;
      else if (autoReloads < AUTO_RELOAD_LIMIT) {
        autoReloads += 1;
        return void startLoad();
      }
    }
    emit();
  }

  /** Whether an action given out for this load and state may still act. */
  const formOpen = (owner: string, turn: number, at: number) =>
    !stopped && turn === loads && at === step && userId === owner && !loaded && consistent();

  function emptyView(owner: string): DraftView {
    const turn = loads;
    const at = step;
    const entered = detached(typed.get(owner) ?? {});
    switch (empty.status) {
      case "no-draft":
        return {
          status: "no-draft",
          participation,
          canCreate: participation === null || participation === "adult_approved",
          entered,
          problem: empty.problem,
          edit: (changes) => keep(owner, turn, at, changes),
          create: () => create(owner, turn, at),
        };
      case "creating":
        // Nothing typed is shown while a create is out: the account is checked again when it ends.
        return { status: "creating", entered: {} };
      case "create-unconfirmed":
        return {
          status: "create-unconfirmed",
          entered,
          check: async () => {
            if (formOpen(owner, turn, at)) await startLoad();
          },
        };
      case "draft-exists":
        return {
          status: "draft-exists",
          entered,
          open: () => {
            if (!formOpen(owner, turn, at)) return;
            forget(owner);
            discarded.add(owner);
            startLoad();
          },
        };
      default:
        return { status: empty.status };
    }
  }

  /** A draft is there, so nothing typed for making one is needed any more. */
  function forget(owner: string) {
    typed.delete(owner);
    sent.delete(owner);
    draftFound(creations, owner, ownsRecord(owner));
  }

  /** The record on file is the attempt this editor made itself, and nothing newer has replaced it. */
  function ownsRecord(owner: string) {
    const mine = own.get(owner);
    const entry = creations.get(owner);
    return Boolean(mine && entry && mine.entry === entry && mine.attempts === entry.attempts);
  }

  function keep(owner: string, turn: number, at: number, changes: Partial<DraftFields>) {
    if (!formOpen(owner, turn, at)) return;
    const kept: Record<string, unknown> = { ...typed.get(owner) };
    for (const [name, value] of Object.entries(Object(changes))) {
      // Photos are not part of creating, and only listed fields are a draft's.
      if (name.endsWith("_photo_path") || !(DRAFT_FIELD_NAMES as readonly string[]).includes(name)) continue;
      const read = said(value);
      if (read !== undefined) kept[name] = detached(read);
    }
    if (Object.keys(kept).length > 0) typed.set(owner, kept as Partial<DraftFields>);
    emit();
  }

  /**
   * What the form says. An earlier attempt whose outcome is still unknown outranks a later one
   * that was merely withdrawn: "nothing was sent" must never hide "it may yet land".
   */
  function problemFor(owner: string, outcome: CreationOutcome | null): CreateProblem | null {
    const unconfirmed = creations.get(owner)?.unconfirmed === true;
    const problem = outcome && problemOf(outcome);
    if (unconfirmed && (problem === null || problem.kind === "not-sent")) return { kind: "not-confirmed" };
    return problem;
  }

  function problemOf(outcome: CreationOutcome): CreateProblem | null {
    switch (outcome.status) {
      case "invalid":
        return { kind: "invalid", violations: outcome.violations };
      case "not-eligible":
        return { kind: "not-eligible" };
      case "username-taken":
      case "not-available":
        return { kind: outcome.status };
      case "unavailable":
        return { kind: "offline" };
      case "cancelled":
        return { kind: "not-sent" };
      default:
        return null;
    }
  }

  async function create(owner: string, turn: number, at: number) {
    // What is shown changes before the first wait, so a second click is already stale.
    if (!formOpen(owner, turn, at)) return;
    sent.add(owner);
    discarded.delete(owner);
    const attemptsBefore = creations.get(owner)?.attempts ?? 0;
    const running = startCreation(
      creations,
      backend,
      owner,
      typed.get(owner) ?? {},
      () => !stopped && turn === loads && userId === owner && identity.who() === owner,
      turnEnds.signal
    );
    const attempt = creations.get(owner);
    // Joining an attempt already out is not making one: the record stays that editor's.
    if (attempt && attempt.attempts !== attemptsBefore) own.set(owner, { entry: attempt, attempts: attempt.attempts });
    show({ status: "creating" });
    emit();
    const outcome = await running;
    if (stopped) return;
    // A definite answer leaves nothing to check, beyond an earlier attempt on record.
    if (!mayBeStored(outcome)) sent.delete(owner);
    if (turn !== loads) return;
    // A draft may be there now. Reading it decides, like any other load.
    if (mayBeStored(outcome)) return startLoad();
    // The form comes back with the athlete's text, so who is signed in is checked first.
    const who = await backend.signIn().catch(() => undefined);
    if (stopped) return;
    // What the check found is already in force (`identity`), wherever the editor is now. A
    // check that cannot be made (offline) is no evidence of a switch, and the form stays.
    const switched = who !== undefined && who?.userId !== owner;
    if (turn !== loads) return;
    if (switched) {
      show(failed(owner));
      return emit();
    }
    if (ownsRecord(owner)) taken(creations, owner);
    if (outcome.status === "not-eligible") participation = outcome.participation;
    show({ status: "no-draft", problem: problemFor(owner, outcome) });
    emit();
  }

  async function flush(draft: Loaded) {
    if (!open(draft)) return !unsavedForLeaving();
    await draft.autosave.flush();
    // Answered for the account verified NOW: the draft may have been dropped meanwhile (B1 review).
    return !unsavedForLeaving();
  }

  function view(): DraftView {
    // A stopped editor holds nothing and shows nothing (B2 review 4).
    if (stopped) return { status: "loading" };
    const hidden = (status: "signed-out" | "account-changed") => {
      const draft = loaded;
      const turn = loads;
      const at = step;
      return { status, keepingChanges: hasUnsavedWork(), recheck: () => recheck(draft, turn, at) };
    };
    if (userId === null || signingOut) return hidden("signed-out");
    // The one gate: nothing private while the latest observation is not the reported account.
    const seenNow = identity.who();
    // Nor while an account's cleanup is queued (B2 review 12): another account's data may still be held somewhere.
    if (userId !== undefined && (seenNow !== userId || identity.reportedNow() !== userId || identity.cleanupPending())) {
      return hidden(seenNow === null ? "signed-out" : "account-changed");
    }
    if (!loaded) {
      return userId && emptyFor === userId ? emptyView(userId) : { status: "loading" };
    }
    const draft = loaded;
    const save = draft.autosave.snapshot();
    if (userId !== draft.owner || save.blocked === "account-changed") return hidden("account-changed");
    if (save.blocked === "signed-out") return hidden("signed-out");
    // Deep copies both ways (B2 review 8): a screen that changes a nested value it was given (a list, say) must
    // not change the stored baseline it is compared with, or an edit already taken in.
    const stored = draft.session.current();
    const fields = detached({ ...stored.fields, ...save.unsaved }) as DraftFields;
    const { design_settings: _design, ...refused } = save.held;
    void _design;
    return {
      status: "ready",
      draftKey: draft.key,
      stored: { draftId: stored.draftId, revision: stored.revision },
      fields,
      values: { ...detached(fields), ...detached(refused) },
      // A copy too: its lists are the session's own (B2 review 9).
      save: detached(save),
      earlierSaveUnconfirmed: identity.writesUnsettled(draft.owner) && save.phase !== "saving",
      edit: (changes) => {
        if (open(draft)) draft.autosave.edit(detached(changes));
      },
      flush: () => flush(draft),
      retry: async () => {
        if (open(draft)) await draft.autosave.retry();
      },
    };
  }

  function emit() {
    if (stopped) return;
    try {
      onChange(view());
    } catch (error) {
      // A screen that throws must not stop the tab's other editors from being told (B2 review 9: a hiding update
      // never reached the second screen, which kept showing the account before). Reported, not swallowed.
      const report = (globalThis as { reportError?: (error: unknown) => void }).reportError;
      if (report) report(error);
      else console.error(error);
    }
  }

  function drop() {
    const draft = loaded;
    loaded = null;
    if (!draft) return;
    draft.autosave.dispose();
    // Actions handed out for this draft (edit, flush, retry, recheck) may still be held by old screens;
    // they act on nothing once it is gone, so it holds nothing private any more either (B1 review).
    draft.session = DROPPED_SESSION;
    draft.autosave = DROPPED_AUTOSAVE;
  }

  async function load() {
    const owner = userId;
    const turn = (loads += 1);
    turnEnds.abort();
    turnEnds = new AbortController();
    drop();
    show({ status: "loading" });
    emptyFor = owner;
    participation = null;
    emit();
    if (!owner) return;
    const current = () => !stopped && turn === loads;
    try {
      // Never inside the sign-in callback, which must not call back into the library.
      cancelWait();
      await new Promise<void>((resolve) => {
        wake = resolve;
        loadTimer = setTimeout(resolve, 0);
      });
      if (!current()) return;
      reading = true;
      restoredWhileReading = false;
      await read(owner, turn, current);
    } catch {
      if (current()) show(failed(owner));
    }
    if (turn === loads) {
      reading = false;
      // Decided after the outcome is known, a thrown check included.
      const again =
        restoredWhileReading && !loaded && consistent() && (empty.status === "unavailable" || empty.status === "create-unconfirmed");
      restoredWhileReading = false;
      if (again && !stopped && autoReloads < AUTO_RELOAD_LIMIT) {
        autoReloads += 1;
        return void startLoad();
      }
    }
    // Something was shown: automatic reading starts counting afresh.
    if (turn === loads && (loaded || empty.status === "no-draft" || empty.status === "draft-exists")) autoReloads = 0;
    if (current()) emit();
  }

  /** A read that failed after a create leaves its outcome to be checked. */
  const failed = (owner: string): Empty => ({
    status: sent.has(owner) || creations.get(owner)?.unconfirmed ? "create-unconfirmed" : "unavailable",
  });

  async function read(owner: string, turn: number, current: () => boolean) {
    /** Anything read while something was withdrawn is read again rather than shown. */
    const withdrawalsAtStart = identity.withdrawals();
    const interrupted = () => identity.withdrawals() !== withdrawalsAtStart;
    // A create from before a remount or a switch: its input is taken on, and if it is
    // still out it is waited for, not repeated.
    const before = seen(creations, owner);
    const earlier = before.entry;
    let answer: CreationOutcome | null = null;
    // Whose record it is. An editor with input of its own has no claim on a record another
    // editor left, unless the record is the attempt this editor made itself.
    const madeHere = own.get(owner);
    const claimable = !typed.has(owner) || (madeHere?.entry === earlier && madeHere?.attempts === earlier?.attempts);
    let claimed = false;
    if (earlier) {
      // A record dropped by a switch or a confirmed sign-out is waited for, never taken on (B2 review 7).
      const mineToo = !earlier.forgotten && !discarded.has(owner) && claimable;
      claimed = mineToo;
      // Nothing an earlier editor typed is taken on, or shown, until a sign-in check made AFTER
      // the wait below has confirmed it is this account's, whatever the last report said.
      if (mineToo) answer = earlier.outcome;
      if (earlier.running) {
        show({ status: "creating" });
        emit();
        const settled = await earlier.running;
        if (mineToo) answer = settled;
        if (!current()) return;
      }
      if (mineToo) {
        if (earlier.unconfirmed || (answer && mayBeStored(answer))) sent.add(owner);
        else sent.delete(owner);
      }
    }
    // One sign-in for everything read here, so that every answer is about one account.
    const who = await backend.signIn();
    // An answer for another account, even one the browser has not yet reported, is in force
    // in `identity` already: the view hides.
    if (!current()) return;
    show(failed(owner));
    if (who?.userId !== owner) return;
    if (claimed && earlier && !typed.has(owner)) typed.set(owner, earlier.entered);
    const pinned: DraftBackend = { signIn: async () => who };

    /** The last look at who is signed in, made with nothing awaited between it and what is shown. */
    const confirmed = async () => {
      const again = await backend.signIn();
      if (!current()) return false;
      if (again?.userId === owner) return true;
      show(failed(owner));
      return false;
    };

    const result = await fetchDraft(pinned, turnEnds.signal);
    if (!current()) return;
    // The token was refused: what is on screen stays "could not be read".
    if (result.status === "signed-out") return;
    if (result.status === "found") {
      if (!(await confirmed())) return;
      if (interrupted()) return show(failed(owner));
      sent.delete(owner);
      // Only the record this read began with. A create made since is somebody else's to take.
      if (unchanged(creations, owner, before)) draftFound(creations, owner, claimed);
      const input = typed.get(owner);
      if (input && !holds(result.draft.fields, input, owner)) return show({ status: "draft-exists" });
      typed.delete(owner);
      const session = openDraftSession(backend, owner, result.draft);
      loaded = {
        key: turn,
        owner,
        session,
        autosave: createAutosave(session, owner, {
          ...deps.autosave,
          onChange: () => {
            if (current()) emit();
          },
        }),
      };
      // Something observed since the last check of this load is not this account: it is told.
      const seenNow = identity.who();
      if (seenNow !== undefined && seenNow !== owner) loaded.autosave.authChanged(seenNow);
    } else if (result.status === "none") {
      const found = await lookUpDraftParticipation(pinned, turnEnds.signal);
      if (!current()) return;
      if (found === "signed-out") return;
      if (!(await confirmed())) return;
      // A lookup cut off by a withdrawal says nothing (null), which would offer Create to anyone.
      if (interrupted()) return show(failed(owner));
      participation = found;
      // Nothing is there. An attempt that may still land stays on record; another may now be sent.
      sent.delete(owner);
      // Only a read that began after the latest attempt counts (B2 review 4): one that began earlier says nothing
      // about a create made since.
      if (unchanged(creations, owner, before)) checkedNoDraft(creations, owner);
      show({ status: "no-draft", problem: problemFor(owner, answer) });
      if (claimed && typed.has(owner) && unchanged(creations, owner, before)) taken(creations, owner);
    }
  }

  const startLoad = () => load();

  const unsubscribe = tabAuth(deps.auth).subscribe((reportedId) => {
    if (stopped) return;
    // Whatever the source: an id that is not an account's is nobody (B2 review 13).
    const next = parseReportId(reportedId);
    autoReloads = 0;
    // After a confirmed sign-out, the next report decides what is shown (a sign-in that did not go out reads afresh).
    const afterSignOut = signingOut;
    signingOut = false;
    identity.markOutside();
    const changed = next !== userId;
    userId = next;
    // A report is an observation too. A repeated one only asks for a fresh check.
    reporting = true;
    try {
      identity.reported(next);
    } finally {
      reporting = false;
    }
    // A report made in reply (from inside `onChange`) has already been handled, and is newer.
    if (userId !== next) return;
    // A sign-out confirmed while this report was being handled (from a screen update it caused): nothing is
    // loaded for it (B2 review 5). The next report decides.
    if (signingOut) return;
    if (loaded) {
      // Sign-in events repeat. Passing each on would put off the pending save, so only a
      // change is passed on, or a return the controller is waiting for, and that only once
      // the account in force agrees (a check that found another account outranks a repeat).
      const { blocked } = loaded.autosave.snapshot();
      if (changed || ((blocked === "signed-out" || blocked === "account-changed") && consistent())) {
        loaded.autosave.authChanged(next, true);
        renewedAt = identity.outsideCount(); // this outside event is spent (B2 review 7)
      }
      emit();
    } else if (changed || (afterSignOut && next !== null)) {
      // Whatever was loading belongs to the account before.
      startLoad();
    } else if (afterSignOut) emit();
  });

  return {
    view,
    reload() {
      autoReloads = 0;
      signingOut = false;
      if (!stopped && userId) startLoad();
    },
    hasUnsavedWork,
    async prepareSignOut() {
      // A newer check makes every earlier handle of this editor stale at once: only the latest answer is confirmed.
      const ask = {};
      latestAsk = ask;
      // The identity generation when the check began: if it changes before the answer, the answer confirms nothing
      // (B2 review 11: a check begun for A that ended "not-verified" after B came and went confirmed a wipe of B's work).
      const began = identity.generation();
      const handle = (check: SignOutCheck, owner: string | null): SignOutTicket => {
        let used = false;
        return {
          check,
          confirm(options) {
            if (stopped || used) return false;
            // One use, refused or not: a refused confirmation is never retried against the same answer.
            used = true;
            const verifiedNow = userId != null && consistent() ? userId : null;
            if (latestAsk !== ask || identity.generation() !== began || owner !== verifiedNow) return false;
            // A plain confirmation never discards work that appeared after the check (B2 review 5).
            if (!options?.discard && owner !== null && tab.leftNow(owner) !== "clean") return false;
            latestAsk = null;
            // A report still being delivered must not reach the editors it has not reached yet and reopen them.
            tabAuth(deps.auth).interrupt();
            tab.signOutConfirmed();
            return true;
          },
        };
      };
      const owner = userId;
      if (stopped || signingOut || owner == null || !consistent()) return handle("not-verified", null);
      // Every editor of the tab answers for the same account, this one included.
      const answer = await tab.prepareSignOut(owner);
      // Re-asked after the wait: the account may have changed meanwhile. Nothing is said about anyone else.
      if (stopped || signingOut || userId !== owner || !consistent()) return handle("not-verified", null);
      // And the work looked at once more, now, synchronously: something may have been typed since (B2 review 6).
      // (Anything typed after this returns is caught by `confirm`, which checks again.)
      const now = tab.leftNow(owner);
      const check: SignOutCheck =
        answer === "unconfirmed" || now === "unconfirmed" ? "unconfirmed" : answer === "unsaved" || now === "unsaved" ? "unsaved" : "clean";
      return handle(check, owner);
    },
    flush: async () => (loaded ? flush(loaded) : !unsavedForLeaving()),
    async verify() {
      if (stopped) return;
      autoReloads = 0;
      identity.markOutside();
      await identity.verify();
      // Confirmed again with nothing changing: a draft stopped by an earlier finding resumes,
      // as a recheck would.
      const draft = loaded;
      if (draft && mine(draft) && consistent() && !open(draft)) {
        const { blocked } = draft.autosave.snapshot();
        if (blocked === "signed-out" || blocked === "account-changed") {
          draft.autosave.authChanged(draft.owner, true);
          renewedAt = identity.outsideCount(); // this outside event is spent (B2 review 7)
          emit();
        }
      }
    },
    stop() {
      stopped = true;
      unlisten();
      turnEnds.abort();
      cancelWait();
      unsubscribe();
      drop();
      typed.clear();
      // Nothing of a create stays reachable from a stopped editor (B2 review): the tab's records hold what a
      // remount needs, and those are dropped by the tab on a verified switch or a confirmed sign-out.
      own.clear();
      sent.clear();
      discarded.clear();
      participation = null;
      emptyFor = undefined;
      empty = { status: "loading" };
    },
  };
}
