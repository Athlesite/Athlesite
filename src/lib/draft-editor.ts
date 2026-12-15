/**
 * The signed-in athlete's draft, loaded and autosaving: everything an editor needs apart
 * from its screens. `use-draft-editor.ts` is the React wrapper.
 *
 * NOT CONNECTED. No page or component imports this.
 *
 * What it keeps to:
 *   - one draft and one autosave controller at a time, for the account it was loaded for;
 *   - a draft is shown only while that account is the one signed in, and is hidden as
 *     soon as a sign-in report or a save says otherwise;
 *   - signing out or switching account hides the draft and keeps its edits IN MEMORY, for
 *     the same account coming back. Nothing is written to browser storage;
 *   - another account's draft is loaded only when `reload` is asked for, which discards
 *     what was kept;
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
import {
  fetchDraft,
  lookUpDraftParticipation,
  openDraftSession,
  said,
  type DraftBackend,
  type DraftParticipationStatus,
} from "@/lib/draft-client";
import {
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
import { createIdentityObserver } from "@/lib/draft-identity";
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
      const { data } = client.auth.onAuthStateChange((_event, session) => listener(session?.user?.id ?? null));
      return () => data.subscription.unsubscribe();
    },
  };
}

export type ReadyDraft = {
  status: "ready";
  /** Changes with each loaded draft. Key form fields by it. */
  draftKey: number;
  /** The draft with every accepted edit. */
  fields: DraftFields;
  /**
   * What inputs should show: `fields`, with refused input over it. Refused design controls
   * are partial, so they are only in `save.held`.
   */
  values: Record<keyof DraftFields, unknown>;
  save: AutosaveSnapshot;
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

export type DraftEditor = {
  view(): DraftView;
  /**
   * Loads the signed-in account's draft afresh: after a conflict, a failed load, or to
   * move to the account now signed in. Discards unsaved edits.
   */
  reload(): void;
  /**
   * True while the verified account has something typed that is not known to be stored. False
   * for any other account, and while no account is verified: see `hasUnsavedWork` inside. (`flush`
   * asks about leaving: the verified account's work, or, while nobody is verified, any kept work.)
   */
  hasUnsavedWork(): boolean;
  /** As `ReadyDraft.flush`. */
  flush(): Promise<boolean>;
  /**
   * Checks who is signed in once, now. For when a sign-in report may have been missed, such as
   * the tab being shown again. Never throws.
   */
  verify(): Promise<void>;
  /** For good: stops listening, stops timers and drops what was not saved. */
  stop(): void;
};

type Loaded = {
  key: number;
  owner: string;
  session: ReturnType<typeof openDraftSession>;
  autosave: ReturnType<typeof createAutosave>;
};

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
  const identity = createIdentityObserver(deps.backend, (next, before) => identityChanged(next, before));
  /** True while a sign-in report is being taken in. */
  let reporting = false;
  /** True while a load is reading. It shows fresh state by itself when it ends. */
  let reading = false;
  /** The account was found again while a load was reading: if that load ends without a draft or form, read again. */
  let restoredWhileReading = false;
  const backend = identity.backend;
  /** The latest observation is the account the browser last reported. */
  const consistent = () => userId !== undefined && userId !== null && identity.who() === userId;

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
    if (loaded?.owner !== owner) return false;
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
   * The answer `flush` gives: is there work the app would lose by leaving? While an account is
   * verified, only ITS work counts, so another account's kept work can neither block it nor be
   * learned from it. While nobody is verified (hidden, signed out, an observation disagreeing) it
   * stays tab-wide, because answering "nothing is unsaved" then would let the app navigate away
   * and lose work kept for its owner. That is the one remaining channel, and it only exists while
   * the screen is hidden: the app must not turn it into a message about whose work it is
   * (docs/proposals/editor-identity.md).
   */
  const unsavedForLeaving = () => {
    if (userId != null && consistent()) return unsavedFor(userId);
    if (typed.size > 0) return true;
    if (!loaded) return false;
    const { unsaved, held } = loaded.session.outstanding();
    return [unsaved, held, loaded.session.unconfirmed()].some((kept) => Object.keys(kept).length > 0);
  };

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
    // What the check finds is put in force by `identity` before this goes on. It acts only if
    // its answer is still the latest word, so a recheck that answers late reopens nothing.
    const who = await backend.signIn().catch(() => undefined);
    if (stopped || !owner || who?.userId !== owner || userId !== owner || identity.who() !== owner) return;
    if (draft) {
      // Hidden by what a save found, with nothing observed since: the check clears it.
      if (mine(draft) && !open(draft)) draft.autosave.authChanged(owner);
      return emit();
    }
    // Without a draft, a check that finds the account again has already read the form afresh.
    emit();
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
      else if (away && userId === next) loaded.autosave.authChanged(next);
    }
    // Back to the reported account after being hidden, with no draft open: whatever was on
    // screen may be out of date, so it is read afresh. (Not for a report: that loads by itself.)
    // While a load is reading, it is left to finish (its own checks would otherwise restart it
    // again and again); if it then ends on "could not be read", it is read once more.
    if (!reporting && before !== undefined && next !== null && next === userId && !loaded) {
      if (reading) restoredWhileReading = true;
      else return void startLoad();
    }
    emit();
  }

  /** Whether an action given out for this load and state may still act. */
  const formOpen = (owner: string, turn: number, at: number) =>
    !stopped && turn === loads && at === step && userId === owner && !loaded && consistent();

  function emptyView(owner: string): DraftView {
    const turn = loads;
    const at = step;
    const entered = typed.get(owner) ?? {};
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
      if (read !== undefined) kept[name] = read;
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
    return loaded === draft && !unsavedForLeaving();
  }

  function view(): DraftView {
    const hidden = (status: "signed-out" | "account-changed") => {
      const draft = loaded;
      const turn = loads;
      const at = step;
      return { status, keepingChanges: hasUnsavedWork(), recheck: () => recheck(draft, turn, at) };
    };
    if (userId === null) return hidden("signed-out");
    // The one gate: nothing private while the latest observation is not the reported account.
    const seenNow = identity.who();
    if (userId !== undefined && seenNow !== userId) return hidden(seenNow === null ? "signed-out" : "account-changed");
    if (!loaded) {
      return userId && emptyFor === userId ? emptyView(userId) : { status: "loading" };
    }
    const draft = loaded;
    const save = draft.autosave.snapshot();
    if (userId !== draft.owner || save.blocked === "account-changed") return hidden("account-changed");
    if (save.blocked === "signed-out") return hidden("signed-out");
    const fields = { ...draft.session.current().fields, ...save.unsaved } as DraftFields;
    const { design_settings: _design, ...refused } = save.held;
    void _design;
    return {
      status: "ready",
      draftKey: draft.key,
      fields,
      values: { ...fields, ...refused },
      save,
      edit: (changes) => {
        if (open(draft)) draft.autosave.edit(changes);
      },
      flush: () => flush(draft),
      retry: async () => {
        if (open(draft)) await draft.autosave.retry();
      },
    };
  }

  function emit() {
    if (!stopped) onChange(view());
  }

  function drop() {
    loaded?.autosave.dispose();
    loaded = null;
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
      if (again && !stopped) return void startLoad();
    }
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
      const mineToo = !discarded.has(owner) && claimable;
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

    const result = await fetchDraft(pinned);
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
      const found = await lookUpDraftParticipation(pinned);
      if (!current()) return;
      if (found === "signed-out") return;
      if (!(await confirmed())) return;
      // A lookup cut off by a withdrawal says nothing (null), which would offer Create to anyone.
      if (interrupted()) return show(failed(owner));
      participation = found;
      // Nothing is there. An attempt that may still land stays on record.
      sent.delete(owner);
      show({ status: "no-draft", problem: problemFor(owner, answer) });
      if (claimed && typed.has(owner) && unchanged(creations, owner, before)) taken(creations, owner);
    }
  }

  const startLoad = () => load();

  const unsubscribe = deps.auth.subscribe((next) => {
    if (stopped) return;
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
    if (loaded) {
      // Sign-in events repeat. Passing each on would put off the pending save, so only a
      // change is passed on, or a return the controller is waiting for, and that only once
      // the account in force agrees (a check that found another account outranks a repeat).
      const { blocked } = loaded.autosave.snapshot();
      if (changed || ((blocked === "signed-out" || blocked === "account-changed") && consistent())) {
        loaded.autosave.authChanged(next);
      }
      emit();
    } else if (changed) {
      // Whatever was loading belongs to the account before.
      startLoad();
    }
  });

  return {
    view,
    reload() {
      if (!stopped && userId) startLoad();
    },
    hasUnsavedWork,
    flush: async () => (loaded ? flush(loaded) : !unsavedForLeaving()),
    async verify() {
      if (stopped) return;
      await identity.verify();
      // Confirmed again with nothing changing: a draft stopped by an earlier finding resumes,
      // as a recheck would.
      const draft = loaded;
      if (draft && mine(draft) && consistent() && !open(draft)) {
        const { blocked } = draft.autosave.snapshot();
        if (blocked === "signed-out" || blocked === "account-changed") {
          draft.autosave.authChanged(draft.owner);
          emit();
        }
      }
    },
    stop() {
      stopped = true;
      turnEnds.abort();
      cancelWait();
      unsubscribe();
      drop();
      typed.clear();
    },
  };
}
