/**
 * Connects Willy's Studio to ONE private draft through the B2 draft editor (draft-editor.ts).
 *
 * Used by the Studio, which the app shows only while its pilot switch is on (studio-pilot.ts; off by default), and nothing here reaches Supabase by itself: it takes
 * the editor's `deps` (a backend and a sign-in source), so today only tests give it one. It writes nowhere but
 * through `ReadyDraft.edit`, which is `save_profile_draft`; it never touches `athlete_profiles`.
 *
 * This replaces the earlier bridge (studio-draft-bridge.ts on claude/u3-0b-design-v14), which sat on the pre-B2
 * client (`fetchDraft`, `openDraftSession`, `createAutosave`). Identity, account switching, sign-out, session
 * hiding and kept edits are now the editor's, and are not redone here. This file only adds what the Studio needs
 * on top:
 *   - the mapping between the Studio's profile and the draft's fields (studio-draft-mapping.ts);
 *   - only the fields that changed are sent, so undo and redo are ordinary edits;
 *   - what the Studio shows about saving (studio-save-status.ts), never "saved" unless the editor says so;
 *   - an explicit conflict choice, which the editor does not have (it only offers `reload`, which drops edits).
 *
 * Rules that keep one account's data away from another:
 *   - `view().studio` is null whenever the editor shows nothing private (opening, signed out, another account,
 *     unavailable) and whenever there is no draft. The adapter's own copy of the Studio's profile is never handed
 *     out then.
 *   - A draft loaded for the first time, or loaded again for any reason other than a conflict choice made in the
 *     same sign-in, is laid over the NEUTRAL base the adapter was given, never over what the Studio held before.
 *     So edits typed for one account can never be sent to another, whatever order the sign-ins arrive in.
 *   - The same draft coming back after a hidden spell (same `draftKey`) keeps the Studio's profile and the editor's
 *     own kept edits. Anything the Studio changed meanwhile is sent then, not before.
 *   - A conflict choice is valid only if nothing hid the editor between asking and the new draft arriving. The
 *     editor's views do not name the account, so a sign-out or switch in between cancels the choice, and the new
 *     draft is laid over the neutral base.
 *   - A confirmed sign-out (`prepareSignOut`) wipes the adapter's memory too.
 *
 * Not here: creating a draft (the page uses `draft()`, the editor's own `NoDraft.create`), photos, film-row ids
 * (they stay on the Studio's rows; a draft is sent `{label, url}` only), publishing.
 */

import {
  createDraftEditor,
  type DraftEditor,
  type DraftEditorDeps,
  type DraftView,
  type ReadyDraft,
  type SignOutTicket,
} from "@/lib/draft-editor";
import type { DraftFields } from "@/lib/draft-fields";
import {
  diffFields,
  draftToStudio,
  sameValue,
  studioToDraft,
  unsupportedList,
  type DesignProbe,
  type StudioProfile,
  type Unsupported,
} from "@/lib/studio-draft-mapping";
import { linkIssues } from "@/lib/studio-link-check";
import { toStudioStatusForView, type SignedOutInfo, type StudioSaveStatus } from "@/lib/studio-save-status";

/** Views in which the editor shows nothing private. */
const NOTHING_PRIVATE = new Set<DraftView["status"]>(["loading", "signed-out", "account-changed", "unavailable"]);

export type ConflictChoice = "mine" | "theirs";

/**
 * How `resolveConflict` ended.
 *   - "resolved": the newer draft is loaded and `view().studio` is the profile to show (`loadId` changed).
 *   - "nothing-to-resolve": no draft is in conflict. Nothing was done.
 *   - "not-loaded": the newer draft could not be read yet (unavailable, none). The choice is kept and applies when
 *     it can be, unless the sign-in changes first.
 *   - "cancelled": the editor was hidden (signed out or another account) before the draft arrived, so the choice
 *     was dropped and nothing typed was sent anywhere.
 */
export type ConflictOutcome = "resolved" | "nothing-to-resolve" | "not-loaded" | "cancelled";

export type StudioAdapterView = {
  /** True while the Studio must not be shown. Then `studio` is null. */
  hidden: boolean;
  /**
   * Counts the times nothing private could be shown (signed out, another account, a confirmed sign-out). Two views with the
   * same epoch had no identity change between them; anything remembered across a different epoch belongs to nobody.
   */
  epoch: number;
  /**
   * Changes whenever the adapter hands the Studio a different profile to load (a draft opened, a conflict resolved).
   * The page loads `studio` into the Studio when this changes, and not otherwise.
   */
  loadId: number;
  /** The profile to show: only while a draft is open and nothing is hidden. */
  studio: StudioProfile | null;
  status: StudioSaveStatus;
  /** The editor's own view, for what the adapter does not do (making a draft). Private only as the editor's is. */
  draft: DraftView;
};

export type StudioDraftAdapter = {
  view(): StudioAdapterView;
  onChange(listener: (view: StudioAdapterView) => void): () => void;
  /** The Studio's whole profile, after any change, undo or redo. */
  studioChanged(profile: StudioProfile): void;
  /** Sends what is waiting. False only while the verified account has work not known to be stored. */
  flush(): Promise<boolean>;
  /** The athlete asked to try again: a save, a failed open, or a check of the sign-in. */
  retry(): Promise<void>;
  /** Checks who is signed in once (the tab shown again, say). Never throws. */
  recheck(): Promise<void>;
  /** After a conflict, an explicit choice. See `ConflictOutcome`. Never decided for the athlete. */
  resolveConflict(choice: ConflictChoice): Promise<ConflictOutcome>;
  /** The editor's own sign-out check. A confirmed sign-out also wipes what the adapter holds. */
  prepareSignOut(): Promise<SignOutTicket>;
  hasUnsavedWork(): boolean;
  /** Loads the draft afresh, dropping unsaved edits (the editor's `reload`). */
  reload(): void;
  /** For good: the editor stops, and the adapter forgets the Studio's profile. */
  dispose(): void;
};

export type StudioDraftAdapterOptions = {
  deps: DraftEditorDeps;
  /** The Studio's profile before any draft: the neutral base every draft is laid over. Copied. */
  base: StudioProfile;
  /** True for a stand-in backend: every status then says so. */
  mock?: boolean;
  /** Which design keys the contract refuses. The real contract by default; tests inject. */
  designProbe?: DesignProbe;
};

type Pending = { choice: ConflictChoice; mine: string[]; epoch: number; fromKey: number };

const copy = <T>(value: T): T => structuredClone(value);

const at = (root: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((value, key) => (typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined), root);

/**
 * What the athlete has done to things a draft cannot hold. A Studio default that was never touched (the level a new
 * Studio starts at) is not the athlete's work: it is neither reported as "not
 * saved" nor counted as something leaving would lose. A value that differs from the neutral base is, and so is anything
 * that exists only because it was typed (a film link's poster, a committed recruiting status).
 */
function changedFromBase(found: Unsupported, studio: StudioProfile, base: StudioProfile): Unsupported {
  return {
    data: found.data.filter((key) => /[. (]/.test(key) || !sameValue(studio.data[key], base.data[key])),
    social: found.social.filter((key) => !sameValue(at(studio.data, `social.${key}`), at(base.data, `social.${key}`))),
    design: found.design.filter((path) => !sameValue(at(studio.design, path), at(base.design, path))),
  };
}

export function createStudioDraftAdapter(options: StudioDraftAdapterOptions): StudioDraftAdapter {
  const base = copy(options.base);
  const mock = options.mock ?? false;
  const probe = options.designProbe;

  /** What the Studio holds: the profile with every typed change, stored or not. Never handed out while hidden. */
  let studio: StudioProfile = copy(base);
  /** The draft fields the draft has been told of, so only a difference is sent. */
  let last: Partial<DraftFields> = {};
  let keyApplied: number | null = null;
  /** Counts the times the editor was hidden or wiped: a conflict choice cannot outlive one. */
  let epoch = 0;
  let loadId = 0;
  let notStored: string[] = [];
  let issues: string[] = [];
  let pending: Pending | null = null;
  /** The last draft shown, so that what was waiting when the sign-in ended can be told truthfully. */
  let lastReady: ReadyDraft | null = null;
  /** Set only by this adapter's own confirmed sign-out, before the editor reports it. */
  let deliberate: { discarded: boolean } | null = null;
  let ended: SignedOutInfo = null;
  let waiter: ((outcome: ConflictOutcome) => void) | null = null;
  let latest: DraftView = { status: "loading" };
  let disposed = false;
  const listeners = new Set<(view: StudioAdapterView) => void>();
  let editor: DraftEditor | null = null;

  const describe = () => {
    const mapped = studioToDraft(studio, probe);
    notStored = unsupportedList(changedFromBase(mapped.unsupported, studio, base));
    issues = linkIssues(studio.data.highlightLinks, "Video");
    return mapped;
  };

  const settle = (outcome: ConflictOutcome) => {
    const done = waiter;
    waiter = null;
    done?.(outcome);
  };

  function build(): StudioAdapterView {
    const hidden = NOTHING_PRIVATE.has(latest.status);
    return {
      hidden,
      epoch,
      loadId,
      studio: latest.status === "ready" ? copy(studio) : null,
      status: toStudioStatusForView(latest, { mock, notStored: latest.status === "ready" ? notStored : [], issues: latest.status === "ready" ? issues : [], ended }),
      draft: latest,
    };
  }

  function emit() {
    if (disposed) return;
    const view = build();
    for (const listener of [...listeners]) {
      try {
        listener(view);
      } catch {
        // A fault in the screen must not stop saving.
      }
    }
  }

  /** A draft the adapter has not laid out yet: this is the only place the Studio's profile is replaced. */
  function opened(ready: ReadyDraft) {
    const ask = pending;
    pending = null;
    const sameSignIn = ask !== null && ask.epoch === epoch && ask.fromKey !== ready.draftKey;
    keyApplied = ready.draftKey;
    loadId += 1;
    if (ask && !sameSignIn) settle("cancelled");

    if (sameSignIn && ask.choice === "theirs") {
      // The athlete chose the newer draft, so what was typed is dropped. Studio-only values stay.
      studio = draftToStudio(ready.fields, studio);
      last = describe().fields;
      settle("resolved");
      return;
    }
    if (sameSignIn && ask.choice === "mine") {
      // The newer draft is the base. Fields only the other side changed come in; fields typed here stay as typed
      // and are sent over the newer draft. A design is one field, so it goes whole.
      const taken = new Set(ask.mine);
      const theirs: Record<string, unknown> = {};
      for (const [field, value] of Object.entries(ready.fields)) if (!taken.has(field)) theirs[field] = value;
      studio = draftToStudio(theirs as Partial<DraftFields>, studio);
      const wanted = describe().fields as Record<string, unknown>;
      last = wanted as Partial<DraftFields>;
      const stored = ready.fields as unknown as Record<string, unknown>;
      const changes: Record<string, unknown> = {};
      for (const field of taken) if (field in wanted && !sameValue(stored[field], wanted[field])) changes[field] = wanted[field];
      // State is final before the edit: the editor may report the new view from inside it.
      settle("resolved");
      if (Object.keys(changes).length > 0) ready.edit(changes);
      return;
    }
    // Anything else: a first open, or a draft loaded again. Nothing typed before belongs to it.
    studio = draftToStudio(ready.fields, base);
    last = describe().fields;
  }

  /** The same draft again (shown after a hidden spell, or any other change to it): send what the Studio changed meanwhile. */
  function carry(ready: ReadyDraft) {
    const mapped = describe();
    const changes = diffFields(last, mapped.fields);
    last = mapped.fields;
    if (Object.keys(changes).length > 0) ready.edit(changes);
  }

  function onView(view: DraftView) {
    if (disposed) return;
    latest = view;
    if (view.status === "ready") {
      lastReady = view;
      ended = null;
      deliberate = null;
    } else if (view.status === "signed-out" && ended === null) {
      // What was waiting is what THIS tab still holds for the same account: unsaved or refused edits, and fields only
      // this tab has. Told once, when the sign-in ends; the next ready view clears it.
      const waiting = lastReady !== null && (Object.keys(lastReady.save.unsaved).length + Object.keys(lastReady.save.held).length + lastReady.save.unconfirmed.length > 0 || notStored.length > 0);
      ended = deliberate ? { reason: "deliberate", discarded: deliberate.discarded } : lastReady ? { reason: "session", kept: waiting } : null;
    } else if (view.status === "account-changed") {
      ended = { reason: "account" };
    }
    if (view.status === "signed-out" || view.status === "account-changed") {
      epoch += 1;
      if (pending) pending = null;
      settle("cancelled");
    }
    if (view.status === "ready") {
      if (view.draftKey !== keyApplied) opened(view);
      else carry(view);
    } else if (view.status !== "loading") {
      // Could not open: the choice, if any, stays for the next open of this sign-in.
      settle("not-loaded");
    }
    emit();
  }

  editor = createDraftEditor(options.deps, onView);
  // The editor may have reported before this line ran; take whatever it shows now.
  if (!disposed && latest.status === "loading") {
    const now = editor.view();
    if (now.status !== "loading") onView(now);
  }

  return {
    view: () => build(),

    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    studioChanged(profile) {
      if (disposed) return;
      studio = copy(profile);
      const mapped = describe();
      // Hidden or still opening: kept, and NOT counted as told, so it is still a difference when the draft shows.
      if (latest.status === "ready" && keyApplied === latest.draftKey) {
        const changes = diffFields(last, mapped.fields);
        last = mapped.fields;
        if (Object.keys(changes).length > 0) latest.edit(changes);
      }
      emit();
    },

    flush: () => (editor ? editor.flush() : Promise.resolve(true)),

    async retry() {
      const view = latest;
      if (view.status === "ready") await view.retry();
      else if (view.status === "signed-out" || view.status === "account-changed") await view.recheck();
      else if (view.status === "unavailable" || view.status === "create-unconfirmed") editor?.reload();
    },

    async recheck() {
      const view = latest;
      if (view.status === "signed-out" || view.status === "account-changed") await view.recheck();
      else await editor?.verify();
    },

    resolveConflict(choice) {
      const view = latest;
      if (disposed || view.status !== "ready" || view.save.phase !== "conflict" || waiter) return Promise.resolve("nothing-to-resolve");
      // What this editor changed and the draft does not hold for certain: waiting, refused, or sent without an answer.
      const mine = [...new Set([...Object.keys(view.save.unsaved), ...Object.keys(view.save.held), ...view.save.unconfirmed])];
      pending = { choice, mine, epoch, fromKey: view.draftKey };
      return new Promise<ConflictOutcome>((resolve) => {
        waiter = resolve;
        editor?.reload();
      });
    },

    async prepareSignOut() {
      const ticket = editor ? await editor.prepareSignOut() : { check: "not-verified" as const, confirm: () => false };
      return {
        check: ticket.check,
        confirm: (confirmOptions) => {
          // Known before the editor reports the sign-out, so the words after it are the athlete's own act.
          deliberate = { discarded: ticket.check === "unsaved" || ticket.check === "unconfirmed" };
          const cleared = ticket.confirm(confirmOptions);
          if (!cleared) deliberate = null;
          if (cleared) {
            lastReady = null;
            // Nothing private stays: not the Studio's profile, not what was told, not a choice waiting.
            epoch += 1;
            studio = copy(base);
            last = {};
            keyApplied = null;
            notStored = [];
            issues = [];
            pending = null;
            settle("cancelled");
          }
          return cleared;
        },
      };
    },

    // Work kept in this tab after a session ended is still work leaving would lose (it is in memory only): the editor itself
    // says false while nobody is verified, so this tab's own record of it counts too.
    hasUnsavedWork: () => (editor ? editor.hasUnsavedWork() : false) || (ended?.reason === "session" && ended.kept),

    reload() {
      pending = null;
      settle("cancelled");
      editor?.reload();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      settle("cancelled");
      editor?.stop();
      editor = null;
      listeners.clear();
      studio = copy(base);
      last = {};
      pending = null;
    },
  };
}
