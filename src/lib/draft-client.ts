/**
 * The app's side of M1 private drafts: create one, read it, and save changes to it.
 *
 * NOT CONNECTED. No page or component imports this, and the database it talks to is
 * not deployed. It is switched on with the new editor, at the same moment M1 is
 * applied (private-draft-cutover.md in PR #40).
 *
 * What it promises the editor:
 *   - a save that may or may not have happened is never sent again on its own. The
 *     session stops until `reconcile` has read the draft back;
 *   - once the draft has moved on elsewhere, the session never writes again;
 *   - one save at a time;
 *   - whatever was not saved is handed back, so typed text is never lost.
 *
 * Nothing here enforces anything. The database checks eligibility, ownership,
 * fields and the revision itself (db/m1/02_private_drafts.sql).
 */

import {
  applyDraftPatch,
  DRAFT_FIELD_NAMES,
  fromDraftFields,
  validateDraftFields,
  type DraftFields,
  type DraftViolation,
} from "@/lib/draft-fields";
import type { ParticipationStatus } from "@/lib/participation";
import {
  classifyDraftSave,
  reconcileDraftSave,
  type ProfileSnapshot,
} from "@/lib/profile-draft";

// ── What the client needs from the database ──────────────────────────────────

/** One answer from the Data API. A request that got no answer has no `code`. */
export type BackendResponse = {
  data: unknown;
  error: { code?: string; details?: string | null } | null;
  status?: number;
};

export type DraftBackend = {
  /** The signed-in athlete, checked with the Auth server, or null. */
  userId(): Promise<string | null>;
  rpc(name: string, args?: Record<string, unknown>): Promise<BackendResponse>;
  /** The one draft row of this owner, or null data when there is none. */
  draftRow(ownerUserId: string, columns: string): Promise<BackendResponse>;
};

export const DRAFT_COLUMNS = ["draft_id", "revision", ...DRAFT_FIELD_NAMES].join(", ");

// ── Participation ────────────────────────────────────────────────────────────

/** `participation_status()` after M1, which adds `not_invited`. */
export type DraftParticipationStatus = ParticipationStatus | "not_invited";

const STATUSES: readonly string[] = [
  "absent", "adult_approved", "minor_pending", "minor_approved", "minor_declined",
  "revoked", "expired", "not_invited",
] satisfies DraftParticipationStatus[];

/** Null when it cannot be told. That is not the same as "absent". */
export async function getDraftParticipation(backend: DraftBackend): Promise<DraftParticipationStatus | null> {
  const response = await ask(() => backend.rpc("participation_status"));
  return !response.error && typeof response.data === "string" && STATUSES.includes(response.data)
    ? (response.data as DraftParticipationStatus)
    : null;
}

// ── Reading ──────────────────────────────────────────────────────────────────

export type StoredDraft = { draftId: string; revision: number; fields: DraftFields };

export type FetchDraftResult =
  | { status: "found"; ownerUserId: string; draft: StoredDraft }
  | { status: "none"; ownerUserId: string }
  | { status: "signed-out" }
  /** No usable answer. Says nothing about whether a draft exists. */
  | { status: "unavailable" };

export async function fetchDraft(backend: DraftBackend): Promise<FetchDraftResult> {
  const ownerUserId = await whoAmI(backend);
  if (ownerUserId === null) return { status: "signed-out" };

  const response = await ask(() => backend.draftRow(ownerUserId, DRAFT_COLUMNS));
  if (response.error) return { status: "unavailable" };
  if (response.data === null) return { status: "none", ownerUserId };

  const draft = toStoredDraft(response.data);
  return draft ? { status: "found", ownerUserId, draft } : { status: "unavailable" };
}

/** A row that is not wholly there is not a draft to edit: saving from it could blank fields. */
function toStoredDraft(row: unknown): StoredDraft | null {
  if (typeof row !== "object" || row === null) return null;
  const source = row as Record<string, unknown>;
  if (!isRevision(source.revision) || typeof source.draft_id !== "string") return null;
  if (DRAFT_FIELD_NAMES.some((name) => source[name] === undefined)) return null;
  return {
    draftId: source.draft_id,
    revision: source.revision,
    fields: Object.fromEntries(DRAFT_FIELD_NAMES.map((name) => [name, source[name]])) as DraftFields,
  };
}

// ── Creating ─────────────────────────────────────────────────────────────────

export type CreateDraftResult =
  | { status: "created"; draftId: string; revision: number }
  /** A draft was already there. NOTHING SENT WAS STORED: fetch it. */
  | { status: "exists"; draftId: string; revision: number }
  | { status: "invalid"; violations: DraftViolation[] }
  | { status: "username-taken" }
  | { status: "not-eligible"; participation: DraftParticipationStatus | null }
  | { status: "signed-out" }
  | { status: "not-available" }
  /** It may or may not have happened. Fetch before doing anything else. */
  | { status: "unknown" };

export async function createDraft(backend: DraftBackend, fields: DraftFields): Promise<CreateDraftResult> {
  const ownerUserId = await whoAmI(backend);
  if (ownerUserId === null) return { status: "signed-out" };

  if (!allFinite(fields)) return { status: "invalid", violations: [{ field: "", code: "out-of-range" }] };
  const checked = validateDraftFields(JSON.stringify(fields), { ownerUserId });
  if (!checked.ok) return { status: "invalid", violations: checked.violations };

  const response = await ask(() => backend.rpc("create_profile_draft", { p_fields: checked.value }));
  if (response.error) {
    if (response.error.code === "23505") return { status: "username-taken" };
    return (await refusal(backend, response)) ?? { status: "unknown" };
  }
  const saved = response.data as { draft_id?: unknown; revision?: unknown; created?: unknown } | null;
  if (!saved || typeof saved.draft_id !== "string" || !isRevision(saved.revision) || typeof saved.created !== "boolean") {
    return { status: "unknown" };
  }
  return { status: saved.created ? "created" : "exists", draftId: saved.draft_id, revision: saved.revision };
}

// ── Saving ───────────────────────────────────────────────────────────────────

export type SaveDraftResult =
  | { status: "saved"; draft: StoredDraft; rejected: DraftViolation[] }
  /** Nothing acceptable was sent. */
  | { status: "invalid"; violations: DraftViolation[] }
  /** The draft moved on or is gone. This session writes no more: fetch and start again. */
  | { status: "stale"; unsaved: Partial<DraftFields> }
  /** A save is still in the air. Send these again when it has answered. */
  | { status: "busy" }
  /** The last save's outcome is unknown. Call `reconcile`; do not resend. */
  | { status: "uncertain"; unsaved: Partial<DraftFields> }
  | { status: "not-eligible"; participation: DraftParticipationStatus | null; unsaved: Partial<DraftFields> }
  | { status: "signed-out"; unsaved: Partial<DraftFields> }
  | { status: "not-available"; unsaved: Partial<DraftFields> }
  | { status: "refused"; violations: DraftViolation[]; unsaved: Partial<DraftFields> };

export type ReconcileResult =
  /** The uncertain save is what is stored. */
  | { status: "saved"; draft: StoredDraft }
  /**
   * The draft has not moved. Sending the changes again is safe, because at most one
   * request for a revision can commit. That is the editor's choice, never automatic.
   */
  | { status: "not-saved"; draft: StoredDraft; unsaved: Partial<DraftFields> }
  | { status: "stale"; unsaved: Partial<DraftFields> }
  /** Still unknown. Try reading again. */
  | { status: "uncertain"; unsaved: Partial<DraftFields> }
  | { status: "nothing-to-reconcile" };

type Pending = { changes: Partial<DraftFields>; fields: DraftFields };

export type DraftSession = {
  /** The last draft known to be stored. */
  current(): StoredDraft;
  state(): "ready" | "saving" | "uncertain" | "stale";
  /** `changes` are fields to change. Unchanged fields are left out. */
  save(changes: Record<string, unknown>): Promise<SaveDraftResult>;
  reconcile(): Promise<ReconcileResult>;
};

/** One editing session on one athlete's draft, started from a fetched draft. */
export function openDraftSession(backend: DraftBackend, ownerUserId: string, draft: StoredDraft): DraftSession {
  let stored = draft;
  let state: ReturnType<DraftSession["state"]> = "ready";
  let pending: Pending | null = null;
  let reconciling: Promise<ReconcileResult> | null = null;

  async function send(changes: Partial<DraftFields>, rejected: DraftViolation[], fields: DraftFields): Promise<SaveDraftResult> {
    const user = await whoAmI(backend);
    // Signing in as someone else must not carry this draft's text into their session.
    if (user !== ownerUserId) {
      state = "ready";
      return { status: "signed-out", unsaved: changes };
    }
    const response = await ask(() =>
      backend.rpc("save_profile_draft", {
        p_draft_id: stored.draftId,
        p_expected_revision: stored.revision,
        p_changes: changes,
      })
    );

    if (response.error) {
      const known = await refusal(backend, response);
      if (known) {
        state = "ready";
        return { ...known, unsaved: changes } as SaveDraftResult;
      }
    }

    const data = response.data as { draft_id?: unknown; revision?: unknown } | null;
    const outcome = classifyDraftSave(
      stored.revision,
      response.error
        ? response.error.code
          ? { kind: "error", code: response.error.code }
          : { kind: "no-response" }
        : data && data.draft_id === stored.draftId && isRevision(data.revision)
          ? { kind: "row", revision: data.revision }
          : { kind: "no-response" }
    );

    switch (outcome.status) {
      case "saved":
        stored = { draftId: stored.draftId, revision: outcome.revision, fields };
        state = "ready";
        return { status: "saved", draft: stored, rejected };
      case "conflict":
        state = "stale";
        return { status: "stale", unsaved: changes };
      case "rejected":
        state = "ready";
        return { status: "refused", violations: fieldViolations(response), unsaved: changes };
      default:
        pending = { changes, fields };
        state = "uncertain";
        return { status: "uncertain", unsaved: changes };
    }
  }

  const session: DraftSession = {
    current: () => stored,
    state: () => state,

    async save(input) {
      if (state === "saving") return { status: "busy" };
      if (!allFinite(input)) return { status: "invalid", violations: [{ field: "", code: "out-of-range" }] };
      const patch = applyDraftPatch(stored.fields, JSON.stringify(input), { ownerUserId });
      if (!patch.ok) return { status: "invalid", violations: patch.violations };
      if (state === "stale") return { status: "stale", unsaved: patch.changes };
      if (state === "uncertain") return { status: "uncertain", unsaved: { ...pending?.changes, ...patch.changes } };
      if (Object.keys(patch.changes).length === 0) return { status: "invalid", violations: patch.rejected };

      // Set before the first await, so a second call cannot slip past.
      state = "saving";
      try {
        return await send(patch.changes, patch.rejected, patch.value);
      } catch {
        // Nothing above should throw. If it does, the request may have left.
        pending = { changes: patch.changes, fields: patch.value };
        state = "uncertain";
        return { status: "uncertain", unsaved: patch.changes };
      }
    },

    // A second call while one is reading gets the same answer: a later read must not
    // judge a save that the first has already settled.
    reconcile() {
      reconciling ??= settle().finally(() => (reconciling = null));
      return reconciling;
    },
  };

  return session;

  async function settle(): Promise<ReconcileResult> {
    if (state !== "uncertain" || !pending) return { status: "nothing-to-reconcile" };
    const { changes, fields } = pending;
    const read = await fetchDraft(backend);
    if (read.status === "unavailable" || read.status === "signed-out") {
      return { status: "uncertain", unsaved: changes };
    }
    const replaced =
      read.status === "none" || read.ownerUserId !== ownerUserId || read.draft.draftId !== stored.draftId;
    const verdict = replaced
      ? { status: "conflict" as const }
      : reconcileDraftSave(
          { expectedRevision: stored.revision, snapshot: toSnapshot(fields) },
          { revision: read.draft.revision, snapshot: toSnapshot(read.draft.fields) }
        );
    // The comparison above reads fields the way the page shows them, which can treat
    // two stored values as one. Only an exact match counts as this save.
    if (
      replaced || verdict.status === "conflict" ||
      (verdict.status === "saved" && !sameFields(read.draft.fields, fields))
    ) {
      pending = null;
      state = "stale";
      return { status: "stale", unsaved: changes };
    }
    stored = read.draft;
    pending = null;
    state = "ready";
    return verdict.status === "saved"
      ? { status: "saved", draft: stored }
      : { status: "not-saved", draft: stored, unsaved: changes };
  }
}

// ── Shared ───────────────────────────────────────────────────────────────────

/** A request that throws got no answer, like one that returns no code. */
async function ask(request: () => Promise<BackendResponse>): Promise<BackendResponse> {
  try {
    return await request();
  } catch {
    return { data: null, error: {}, status: 0 };
  }
}

async function whoAmI(backend: DraftBackend): Promise<string | null> {
  try {
    return await backend.userId();
  } catch {
    return null;
  }
}

/** Answers that prove nothing was written and say why. Null for every other error. */
async function refusal(backend: DraftBackend, response: BackendResponse) {
  const code = response.error?.code;
  if (code === "42501") {
    return { status: "not-eligible" as const, participation: await getDraftParticipation(backend) };
  }
  // The token was rejected before anything ran.
  if (code === "PGRST301" || code === "PGRST303") return { status: "signed-out" as const };
  // The function does not exist: this database does not have M1.
  if (code === "PGRST202") return { status: "not-available" as const };
  if (code === "23514") return { status: "invalid" as const, violations: fieldViolations(response) };
  return null;
}

/** The database names the problem as `field:code` in the error's details. */
function fieldViolations(response: BackendResponse): DraftViolation[] {
  const match = /^([A-Za-z0-9_.[\]]{0,100}):([a-z-]{1,40})$/.exec(response.error?.details ?? "");
  return match ? [{ field: match[1], code: match[2] as DraftViolation["code"] }] : [];
}

const isRevision = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1;

/** `JSON.stringify` would turn NaN or Infinity into null, which clears a field. */
function allFinite(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || value === null) return true;
  return Object.values(value).every(allFinite);
}

/** Equal stored values, ignoring the order of object keys. */
function sameFields(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => sameFields((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  );
}

/** For comparing only. A draft has no photo hash until publishing exists. */
function toSnapshot(fields: DraftFields): ProfileSnapshot {
  return { ...fromDraftFields(fields), heroPhotoSha256: null };
}
