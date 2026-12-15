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
 *     (draft-create.ts). An unknown outcome is read back, never sent again unasked.
 *
 * Requests already started are not cancelled by `stop` or a switch; their answers are
 * ignored, and each has a time limit.
 */

import { createAutosave, type AutosaveOptions, type AutosaveSnapshot } from "@/lib/draft-autosave";
import {
  fetchDraft,
  getDraftParticipation,
  openDraftSession,
  sameFields,
  said,
  type DraftBackend,
  type DraftParticipationStatus,
} from "@/lib/draft-client";
import { startCreation, tabCreations, type Creation, type Creations } from "@/lib/draft-create";
import { DRAFT_FIELD_NAMES, type DraftFields, type DraftViolation } from "@/lib/draft-fields";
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
  | { kind: "not-confirmed" };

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
  /** True while something typed is not known to be stored, shown or not. */
  hasUnsavedWork(): boolean;
  /** As `ReadyDraft.flush`. */
  flush(): Promise<boolean>;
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
  | { status: "loading" | "unavailable" | "creating" | "draft-exists" }
  | { status: "create-unconfirmed"; creation: Creation }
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
  let loads = 0;
  /**
   * Only the latest check of the sign-in counts, and none outlives a sign-in report or a
   * newly found block.
   */
  let verifications = 0;
  let loadTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const creations = deps.creations ?? tabCreations;
  /** What each account typed where there was no draft yet. In memory only. */
  const typed = new Map<string, Partial<DraftFields>>();
  let participation: DraftParticipationStatus | null = null;
  /** A sign-out or switch found while creating, before any report of it. */
  let formBlock: "signed-out" | "account-changed" | null = null;

  const hasUnsavedWork = () => {
    if (typed.size > 0) return true;
    if (!loaded) return false;
    const { unsaved, held } = loaded.session.outstanding();
    return [unsaved, held, loaded.session.unconfirmed()].some((kept) => Object.keys(kept).length > 0);
  };

  const mine = (draft: Loaded) => !stopped && loaded === draft && userId === draft.owner;
  /** Whether this draft may be shown and typed into now. */
  const open = (draft: Loaded) => {
    if (!mine(draft)) return false;
    const { blocked } = draft.autosave.snapshot();
    return blocked !== "signed-out" && blocked !== "account-changed";
  };

  async function recheck() {
    const draft = loaded;
    // Only for something hidden: nothing is to be recovered from what is open.
    if (draft ? !mine(draft) || open(draft) : !formBlock) return;
    const owner = draft ? draft.owner : userId;
    const turn = (verifications += 1);
    const who = await deps.backend.signIn().catch(() => null);
    if (turn !== verifications || stopped || !owner || who?.userId !== owner) return;
    if (!draft) return startLoad();
    if (!mine(draft)) return;
    draft.autosave.authChanged(draft.owner);
    emit();
  }

  /** Whether an action given out in load `turn` may still act. */
  const formOpen = (owner: string, turn: number) =>
    !stopped && turn === loads && userId === owner && !loaded && !formBlock;

  function emptyView(owner: string): DraftView {
    const turn = loads;
    const entered = typed.get(owner) ?? {};
    switch (empty.status) {
      case "no-draft":
        return {
          status: "no-draft",
          participation,
          canCreate: participation === null || participation === "adult_approved",
          entered,
          problem: empty.problem,
          edit: (changes) => keep(owner, turn, changes),
          create: () => create(owner, turn),
        };
      case "creating":
        return { status: "creating", entered };
      case "create-unconfirmed": {
        const { creation } = empty;
        return {
          status: "create-unconfirmed",
          entered,
          check: async () => {
            if (!formOpen(owner, turn) || empty.status !== "create-unconfirmed") return;
            await readBack(creation, owner, turn);
          },
        };
      }
      case "draft-exists":
        return {
          status: "draft-exists",
          entered,
          open: () => {
            if (!formOpen(owner, turn) || empty.status !== "draft-exists") return;
            typed.delete(owner);
            startLoad();
          },
        };
      default:
        return { status: empty.status };
    }
  }

  function keep(owner: string, turn: number, changes: Partial<DraftFields>) {
    if (!formOpen(owner, turn) || empty.status !== "no-draft") return;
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

  async function create(owner: string, turn: number) {
    // The status changes before the first wait, so a second click finds it changed.
    if (!formOpen(owner, turn) || empty.status !== "no-draft") return;
    const current = () => !stopped && turn === loads;
    const creation = startCreation(creations, deps.backend, owner, typed.get(owner) ?? {}, () =>
      formOpen(owner, turn)
    );
    empty = { status: "creating" };
    emit();
    const outcome = await creation.done;
    if (!current()) return;
    switch (outcome.status) {
      case "created":
        typed.delete(owner);
        return startLoad();
      // "Exists" may be our own earlier request having landed, so both are read back.
      case "exists":
      case "unknown":
        return readBack(creation, owner, turn);
      case "signed-out":
      case "account-changed":
        formBlock = outcome.status;
        empty = { status: "no-draft", problem: null };
        break;
      case "not-eligible":
        participation = outcome.participation;
        empty = { status: "no-draft", problem: { kind: "not-eligible" } };
        break;
      case "invalid":
        empty = { status: "no-draft", problem: { kind: "invalid", violations: outcome.violations } };
        break;
      case "unavailable":
        empty = { status: "no-draft", problem: { kind: "offline" } };
        break;
      default:
        empty = { status: "no-draft", problem: { kind: outcome.status } };
    }
    emit();
  }

  /** Reads, and never writes, to learn what became of a create. */
  async function readBack(creation: Creation, owner: string, turn: number) {
    const current = () => !stopped && turn === loads;
    empty = { status: "creating" };
    emit();
    let other = false;
    const result = await fetchDraft({
      async signIn() {
        const who = await deps.backend.signIn();
        other = !!who && who.userId !== owner;
        return other ? null : who;
      },
    });
    if (!current()) return;
    if (result.status === "found") {
      creations.delete(owner);
      if (sameFields(result.draft.fields, creation.fields)) {
        typed.delete(owner);
        return startLoad();
      }
      empty = { status: "draft-exists" };
    } else if (result.status === "none") {
      empty = { status: "no-draft", problem: { kind: "not-confirmed" } };
    } else if (result.status === "signed-out") {
      formBlock = other ? "account-changed" : "signed-out";
      empty = { status: "create-unconfirmed", creation };
    } else {
      empty = { status: "create-unconfirmed", creation };
    }
    emit();
  }

  async function flush(draft: Loaded) {
    if (!open(draft)) return !hasUnsavedWork();
    await draft.autosave.flush();
    return loaded === draft && !hasUnsavedWork();
  }

  function view(): DraftView {
    const hidden = (status: "signed-out" | "account-changed") => ({
      status,
      keepingChanges: hasUnsavedWork(),
      recheck,
    });
    if (userId === null) return hidden("signed-out");
    if (!loaded) {
      if (formBlock) return hidden(formBlock);
      return userId ? emptyView(userId) : { status: "loading" };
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
    drop();
    empty = { status: "loading" };
    formBlock = null;
    participation = null;
    emit();
    if (!owner) return;
    const current = () => !stopped && turn === loads;
    try {
      // Never inside the sign-in callback, which must not call back into the library.
      clearTimeout(loadTimer);
      await new Promise((resolve) => (loadTimer = setTimeout(resolve, 0)));
      if (!current()) return;
      await read(owner, turn, current);
    } catch {
      if (!current()) return;
      empty = { status: "unavailable" };
    }
    if (current()) emit();
  }

  async function read(owner: string, turn: number, current: () => boolean) {
    // A create still out, from before a remount or a switch, is waited for, not repeated.
    const earlier = creations.get(owner);
    if (earlier && !earlier.outcome) {
      empty = { status: "creating" };
      emit();
      await earlier.done;
      if (!current()) return;
    }
    // One sign-in for everything read here, so that every answer is about one account.
    const who = await deps.backend.signIn();
    if (!current()) return;
    // Including an answer for an account the browser has not yet reported.
    empty = { status: "unavailable" };
    if (who?.userId !== owner) return;
    const pinned: DraftBackend = { signIn: async () => who };

    const result = await fetchDraft(pinned);
    if (!current()) return;
    if (result.status === "found") {
      creations.delete(owner);
      typed.delete(owner);
      const session = openDraftSession(deps.backend, owner, result.draft);
      let identityBlock: string | null = null;
      loaded = {
        key: turn,
        owner,
        session,
        autosave: createAutosave(session, owner, {
          ...deps.autosave,
          onChange: ({ blocked }) => {
            const found = blocked === "signed-out" || blocked === "account-changed" ? blocked : null;
            if (found && found !== identityBlock) verifications += 1;
            identityBlock = found;
            if (current()) emit();
          },
        }),
      };
    } else if (result.status === "none") {
      const found = await getDraftParticipation(pinned);
      if (!current()) return;
      participation = found;
      const unknown = creations.get(owner);
      if (unknown && !typed.has(owner)) typed.set(owner, unknown.entered);
      empty = { status: "no-draft", problem: unknown ? { kind: "not-confirmed" } : null };
    }
  }

  const startLoad = () => void load();

  const unsubscribe = deps.auth.subscribe((next) => {
    if (stopped) return;
    const changed = next !== userId;
    userId = next;
    verifications += 1;
    if (!loaded && !changed && formBlock) return startLoad();
    if (loaded) {
      // Sign-in events repeat. Passing each on would put off the pending save, so only a
      // change is passed on, or a return the controller is waiting for.
      const { blocked } = loaded.autosave.snapshot();
      if (changed || blocked === "signed-out" || blocked === "account-changed") loaded.autosave.authChanged(next);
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
    flush: async () => (loaded ? flush(loaded) : !hasUnsavedWork()),
    stop() {
      stopped = true;
      clearTimeout(loadTimer);
      unsubscribe();
      drop();
      typed.clear();
    },
  };
}
