/**
 * Connects Willy's Studio to ONE private draft, through the reviewed draft client and
 * autosave controller.
 *
 * NOT CONNECTED to the real editor or to Supabase. It takes any `DraftBackend`; today only a
 * mock is given to it. Nothing here touches browser storage: unsaved edits live in the
 * session's memory and in the Studio's own state, and nowhere else.
 *
 * How it works:
 *   - The Studio announces its whole profile after every change, undo and redo. The bridge
 *     maps it (studio-draft-mapping.ts) and sends only the fields that differ from the last
 *     one it saw. Undo and redo are therefore ordinary edits.
 *   - The autosave controller decides when to send, one request at a time, and never resends
 *     a write whose outcome is unknown. The bridge adds nothing to that, and takes nothing away.
 *   - `status()` says what is true (studio-save-status.ts). It says "saved" only for a draft
 *     the backend confirmed, and a mock backend is always labelled.
 *   - The Studio's values are never altered by a failed save. What the athlete typed stays in
 *     the Studio, and the session keeps it too until it is stored.
 *   - Signed out or another account: `hidden()` is true, and the page must cover the Studio.
 *     Edits are kept in memory for the same account coming back. The cover is the page's job;
 *     a real port must unmount the editor instead.
 *   - A conflict is never resolved silently. `resolveConflict` takes an explicit choice.
 *
 * Not here: creating a draft (unreviewed), photos, publishing.
 */

import { createAutosave, type Autosave, type AutosaveOptions } from "@/lib/draft-autosave";
import {
  fetchDraft,
  openDraftSession,
  type DraftBackend,
  type DraftSession,
  type StoredDraft,
} from "@/lib/draft-client";
import type { DraftFields } from "@/lib/draft-fields";
import {
  diffFields,
  draftToStudio,
  studioToDraft,
  unsupportedList,
  type DesignProbe,
  type StudioProfile,
} from "@/lib/studio-draft-mapping";
import { linkIssues } from "@/lib/studio-link-check";
import { toStudioStatus, type StudioSaveStatus } from "@/lib/studio-save-status";

export type StudioDraftBridge = {
  /** The Studio's whole profile, after any change, undo or redo. */
  studioChanged(profile: StudioProfile): void;
  status(): StudioSaveStatus;
  onStatus(listener: (status: StudioSaveStatus) => void): () => void;
  /** Sends what is waiting, now. Never overrides a block. */
  flush(): Promise<StudioSaveStatus>;
  /** The athlete asked to try again after a block. */
  retry(): Promise<StudioSaveStatus>;
  /** Report who is signed in whenever that changes. */
  authChanged(userId: string | null): void;
  /** Checks the sign-in, and only then shows the Studio again. */
  recheck(): Promise<void>;
  /**
   * After a conflict, an explicit choice. "theirs": load the newer draft and drop what was typed.
   * "mine": keep what was typed here and send it over the newer draft, taking in whatever the other
   * side changed that was not touched here. Returns the profile to load into the Studio (both
   * choices change it), or null if there was nothing to resolve.
   */
  resolveConflict(choice: "mine" | "theirs"): Promise<StudioProfile | null>;
  /** True while the Studio must not be shown. */
  hidden(): boolean;
  /** True while anything typed is not known to be stored. Shown or hidden. */
  hasUnsavedWork(): boolean;
  /** Stops for good. What was not saved is gone. */
  dispose(): void;
};

export type BridgeOpenResult =
  | { ok: true; bridge: StudioDraftBridge; studio: StudioProfile; status: StudioSaveStatus }
  | { ok: false; reason: "no-draft" | "signed-out" | "account-changed" | "unavailable"; status: StudioSaveStatus };

export type BridgeOptions = {
  backend: DraftBackend;
  ownerUserId: string;
  /** The Studio's profile as it is now. The draft is laid over it. */
  studio: StudioProfile;
  /** True for a stand-in backend: every status then says so. */
  mock?: boolean;
  autosave?: Omit<AutosaveOptions, "onChange">;
  /** Which design keys the contract refuses. The real contract by default; tests inject. */
  designProbe?: DesignProbe;
};

export async function openStudioDraft(options: BridgeOptions): Promise<BridgeOpenResult> {
  const mock = options.mock ?? false;
  const found = await fetchDraft(options.backend);
  if (found.status === "none") return { ok: false, reason: "no-draft", status: toStudioStatus(null, { noDraft: true, mock }) };
  if (found.status === "signed-out") {
    return { ok: false, reason: "signed-out", status: failedOpen("signed-out", mock, "Signed out", "Sign in to open your draft.") };
  }
  if (found.status === "unavailable") {
    return { ok: false, reason: "unavailable", status: failedOpen("offline", mock, "Couldn't open your draft", "The server could not be reached.") };
  }
  if (found.ownerUserId !== options.ownerUserId) {
    return {
      ok: false,
      reason: "account-changed",
      status: failedOpen("account-changed", mock, "Another account is signed in", "Nothing of the draft is shown."),
    };
  }
  const bridge = new Bridge(options, found.draft);
  return { ok: true, bridge, studio: bridge.initialStudio(), status: bridge.status() };
}

function failedOpen(kind: StudioSaveStatus["kind"], mock: boolean, text: string, detail: string): StudioSaveStatus {
  return { kind, studioState: "error", text, short: text, detail, confirmed: false, mock, actions: ["recheck"], pending: [], notStored: [], issues: [] };
}

class Bridge implements StudioDraftBridge {
  private session: DraftSession;
  private autosave: Autosave;
  private studio: StudioProfile;
  /** What the Studio looked like, as draft fields, when the bridge last heard from it. */
  private last: Partial<DraftFields>;
  private notStored: string[] = [];
  /** Film links a draft would refuse, said in words. Found before anything is sent. */
  private issues: string[] = [];
  private listeners = new Set<(status: StudioSaveStatus) => void>();
  private disposed = false;
  /** Counts replacements of the session, so an answer for an old one is ignored. */
  private generation = 0;
  private checks = 0;
  private options: BridgeOptions;

  constructor(options: BridgeOptions, draft: StoredDraft) {
    this.options = options;
    this.studio = draftToStudio(draft.fields, options.studio);
    const mapped = studioToDraft(this.studio, options.designProbe);
    this.last = mapped.fields;
    this.notStored = unsupportedList(mapped.unsupported);
    this.issues = linkIssues(this.studio.data.highlightLinks, "Video");
    this.session = openDraftSession(options.backend, options.ownerUserId, draft);
    this.autosave = this.makeAutosave();
    // The Studio as it was handed over may differ from the draft: those are edits like any other.
    this.studioChanged(options.studio);
  }

  /** The draft laid over the Studio profile it was opened with. */
  initialStudio(): StudioProfile {
    return draftToStudio(this.session.current().fields, this.options.studio);
  }

  private makeAutosave(): Autosave {
    const generation = this.generation;
    return createAutosave(this.session, this.options.ownerUserId, {
      ...this.options.autosave,
      onChange: () => {
        if (generation === this.generation) this.emit();
      },
    });
  }

  studioChanged(profile: StudioProfile): void {
    if (this.disposed) return;
    this.studio = profile;
    // While another account is signed in nothing is taken, and `last` is NOT moved on, so what the
    // Studio changed meanwhile is still a difference when the owner comes back.
    if (this.autosave.snapshot().blocked === "account-changed") return;
    const mapped = studioToDraft(profile, this.options.designProbe);
    this.notStored = unsupportedList(mapped.unsupported);
    this.issues = linkIssues(profile.data.highlightLinks, "Video");
    const changes = diffFields(this.last, mapped.fields);
    this.last = mapped.fields;
    if (Object.keys(changes).length > 0) this.autosave.edit(changes);
    this.emit();
  }

  status(): StudioSaveStatus {
    const snapshot = this.autosave.snapshot();
    return toStudioStatus(snapshot, {
      mock: this.options.mock,
      notStored: snapshot.blocked === "account-changed" ? [] : this.notStored,
      issues: snapshot.blocked === "account-changed" ? [] : this.issues,
    });
  }

  private emit() {
    if (this.disposed) return;
    const status = this.status();
    for (const listener of [...this.listeners]) {
      try {
        listener(status);
      } catch {
        // A fault in the screen must not stop saving.
      }
    }
  }

  onStatus(listener: (status: StudioSaveStatus) => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  async flush() {
    await this.autosave.flush();
    return this.status();
  }

  async retry() {
    await this.autosave.retry();
    return this.status();
  }

  authChanged(userId: string | null) {
    this.checks += 1;
    this.autosave.authChanged(userId);
    // The owner is back: whatever the Studio changed meanwhile is sent like any other edit.
    if (userId === this.options.ownerUserId) this.studioChanged(this.studio);
    this.emit();
  }

  hidden() {
    const { blocked, phase } = this.autosave.snapshot();
    return phase === "closed" || blocked === "signed-out" || blocked === "account-changed";
  }

  async recheck() {
    if (this.disposed || !this.hidden()) return;
    const turn = (this.checks += 1);
    const generation = this.generation;
    let userId: string | null = null;
    try {
      userId = (await this.options.backend.signIn())?.userId ?? null;
    } catch {
      return;
    }
    // Only the latest check counts, and none outlives a report or a new session.
    if (this.disposed || turn !== this.checks || generation !== this.generation) return;
    if (userId !== this.options.ownerUserId) return;
    this.autosave.authChanged(userId);
    this.studioChanged(this.studio);
    this.emit();
  }

  async resolveConflict(choice: "mine" | "theirs"): Promise<StudioProfile | null> {
    if (this.disposed || this.autosave.snapshot().phase !== "conflict") return null;
    const generation = this.generation;
    const fresh = await fetchDraft(this.options.backend);
    if (this.disposed || generation !== this.generation) return null;
    if (fresh.status !== "found" || fresh.ownerUserId !== this.options.ownerUserId) return null;

    // The fields this editor changed and the draft does not hold for certain, taken before the old
    // controller goes: waiting, refused, or sent without an answer.
    const outstanding = this.session.outstanding();
    const mine = new Set<string>([
      ...Object.keys(outstanding.unsaved),
      ...Object.keys(outstanding.held),
      ...this.session.unconfirmed(),
    ]);

    this.autosave.dispose();
    this.generation += 1;
    this.session = openDraftSession(this.options.backend, this.options.ownerUserId, fresh.draft);
    this.autosave = this.makeAutosave();

    if (choice === "theirs") {
      // The athlete chose the newer draft, so what was typed here is dropped.
      const loaded = draftToStudio(fresh.draft.fields, this.studio);
      this.studio = loaded;
      this.last = studioToDraft(loaded, this.options.designProbe).fields;
      this.emit();
      return loaded;
    }

    // Mine: the newer draft is the base. Fields only the other side changed come into the Studio;
    // fields this editor changed stay as typed, and are sent over the newer draft. Those fields,
    // and only those, overwrite the other side's version. A design is one field, so it goes whole.
    const theirs: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(fresh.draft.fields)) if (!mine.has(field)) theirs[field] = value;
    const merged = draftToStudio(theirs as Partial<DraftFields>, this.studio);
    this.studio = merged;
    const wanted = studioToDraft(merged, this.options.designProbe).fields as Record<string, unknown>;
    this.last = wanted as Partial<DraftFields>;
    const changes: Record<string, unknown> = {};
    for (const field of mine) if (field in wanted) changes[field] = wanted[field];
    if (Object.keys(changes).length > 0) this.autosave.edit(changes);
    this.emit();
    return merged;
  }

  hasUnsavedWork() {
    if (this.disposed) return false;
    const { unsaved, held } = this.session.outstanding();
    return Object.keys(unsaved).length > 0 || Object.keys(held).length > 0 || this.session.unconfirmed().length > 0;
  }

  dispose() {
    if (this.disposed) return;
    this.autosave.dispose();
    this.disposed = true;
    this.listeners.clear();
  }
}
