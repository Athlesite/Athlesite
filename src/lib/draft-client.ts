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
 *   - every edit given to the session is kept until the database confirms it, including
 *     edits made while a save is pending or uncertain, and input the checks refused;
 *   - a request goes out with the very sign-in whose owner was checked.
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

/**
 * One signed-in athlete. Every request made through it carries the same access token as
 * the one `userId` was verified from, even if the browser signs in as somebody else.
 */
export type DraftSignIn = {
  userId: string;
  /**
   * `signal` withdraws the request: if it fires before the request has left, nothing is sent;
   * after, the answer is not waited for (and what happened is unknown).
   */
  rpc(name: string, args?: Record<string, unknown>, signal?: AbortSignal): Promise<BackendResponse>;
  /** The one draft row of this athlete, or null data when there is none. `signal` as for `rpc`. */
  draftRow(columns: string, signal?: AbortSignal): Promise<BackendResponse>;
};

/**
 * One signal that fires when either does. `AbortSignal.any` is missing from some supported
 * browsers (Safari before 17.4), where using it would stop every request before it left.
 */
export function anyOf(first: AbortSignal, second: AbortSignal): AbortSignal {
  if (typeof AbortSignal.any === "function") return AbortSignal.any([first, second]);
  const both = new AbortController();
  const stop = () => both.abort();
  if (first.aborted || second.aborted) both.abort();
  first.addEventListener("abort", stop, { once: true });
  second.addEventListener("abort", stop, { once: true });
  return both.signal;
}

/**
 * A sign-in check that could not be completed (the Auth server did not answer), made while the
 * browser's own stored session names `storedUserId`. That account is not verified, so it never
 * confirms anything; but a stored session of ANOTHER account is evidence enough to hide.
 */
export function uncheckedSignIn(storedUserId: string | null): Error {
  return Object.assign(new Error("the sign-in cannot be checked"), { storedUserId });
}

/** The stored account an unfinished check saw, or undefined when the failure says nothing. */
export function storedUserOf(failure: unknown): string | null | undefined {
  const stored = (failure as { storedUserId?: unknown } | null)?.storedUserId;
  return typeof stored === "string" || stored === null ? stored : undefined;
}

export type DraftBackend = {
  /** Null when nobody is signed in. Throws when that cannot be told. */
  signIn(): Promise<DraftSignIn | null>;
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
  const answer = await lookUpDraftParticipation(backend);
  return answer === "signed-out" ? null : answer;
}

/** As `getDraftParticipation`, but says when nobody is signed in. */
export async function lookUpDraftParticipation(
  backend: DraftBackend
): Promise<DraftParticipationStatus | "signed-out" | null> {
  const who = await signedIn(backend);
  if (who === "signed-out") return "signed-out";
  return who === "unavailable" ? null : participationOf(who);
}

/** The token was rejected before anything ran: a sign-out, not an outage. */
/** The Data API refused the access token: whoever it was checked for is no longer signed in. */
export const isRejectedToken = (code: string | undefined) => code === "PGRST301" || code === "PGRST303";

async function participationOf(who: DraftSignIn): Promise<DraftParticipationStatus | "signed-out" | null> {
  const response = await ask(() => who.rpc("participation_status"));
  if (isRejectedToken(response.error?.code)) return "signed-out";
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
  const who = await signedIn(backend);
  return typeof who === "string" ? { status: who } : readDraft(who);
}

async function readDraft(who: DraftSignIn): Promise<FetchDraftResult> {
  const response = await ask(() => who.draftRow(DRAFT_COLUMNS));
  if (response.error) {
    return { status: isRejectedToken(response.error.code) ? "signed-out" : "unavailable" };
  }
  if (response.data === null) return { status: "none", ownerUserId: who.userId };

  const draft = toStoredDraft(response.data);
  return draft ? { status: "found", ownerUserId: who.userId, draft } : { status: "unavailable" };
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
  /** The sign-in could not be checked. Nothing was sent. */
  | { status: "unavailable" }
  | { status: "not-available" }
  /** It may or may not have happened. Fetch before doing anything else. */
  | { status: "unknown" };

export async function createDraft(backend: DraftBackend, fields: DraftFields): Promise<CreateDraftResult> {
  const who = await signedIn(backend);
  if (typeof who === "string") return { status: who };

  if (!allFinite(fields)) return { status: "invalid", violations: [{ field: "", code: "out-of-range" }] };
  const checked = validateDraftFields(JSON.stringify(fields), { ownerUserId: who.userId });
  if (!checked.ok) return { status: "invalid", violations: checked.violations };

  const response = await ask(() => who.rpc("create_profile_draft", { p_fields: checked.value }));
  if (response.error) {
    if (response.error.code === "23505") return { status: "username-taken" };
    return (await refusal(who, response)) ?? { status: "unknown" };
  }
  const saved = response.data as { draft_id?: unknown; revision?: unknown; created?: unknown } | null;
  if (!saved || typeof saved.draft_id !== "string" || !isRevision(saved.revision) || typeof saved.created !== "boolean") {
    return { status: "unknown" };
  }
  return { status: saved.created ? "created" : "exists", draftId: saved.draft_id, revision: saved.revision };
}

// ── Saving ───────────────────────────────────────────────────────────────────

/** What the session still holds for the athlete. */
export type Outstanding = {
  /** Accepted edits the database has not confirmed. `save({})` sends them. */
  unsaved: Partial<DraftFields>;
  /** Input the checks refused, as typed, until a later value for the field passes. */
  held: Record<string, unknown>;
};

export type SaveDraftResult = Outstanding &
  (
    | { status: "saved"; draft: StoredDraft; rejected: DraftViolation[] }
    /** Every edit given is already what is stored. Nothing was sent. */
    | { status: "unchanged" }
    /** Nothing acceptable to send. */
    | { status: "invalid"; violations: DraftViolation[] }
    /** The draft moved on or is gone. This session writes no more: fetch and start again. */
    | { status: "stale" }
    /** A save is still in the air. These edits are kept for the next one. */
    | { status: "busy" }
    /** The last save's outcome is unknown. Call `reconcile`; do not resend. */
    | { status: "uncertain" }
    | { status: "not-eligible"; participation: DraftParticipationStatus | null }
    | { status: "signed-out" }
    /** Somebody else is signed in. Nothing was sent, and the editor must hide the draft. */
    | { status: "account-changed" }
    /** The caller withdrew the save before it left. */
    | { status: "cancelled" }
    | { status: "unavailable" }
    | { status: "not-available" }
    /** The database refused these fields. They moved to `held`. */
    | { status: "refused"; violations: DraftViolation[] }
  );

export type ReconcileResult =
  | ({ status: "nothing-to-reconcile" } & Outstanding)
  /** The uncertain save is what is stored. `unsaved` holds only later edits. */
  | ({ status: "saved"; draft: StoredDraft } & Outstanding)
  /**
   * The draft has not moved. The first request may still arrive; sending again is safe,
   * because at most one request for a revision can commit, and if the first one wins the
   * next save answers `stale`. Sending again is the editor's choice, never automatic.
   */
  | ({ status: "not-saved"; draft: StoredDraft } & Outstanding)
  | ({ status: "stale" } & Outstanding)
  /** Still unknown. Try reading again. */
  | ({ status: "uncertain" } & Outstanding)
  /** Nobody is signed in. Still unknown, and the editor must hide the draft. */
  | ({ status: "signed-out" } & Outstanding)
  /** Somebody else is signed in. Still unknown, and the editor must hide the draft. */
  | ({ status: "account-changed" } & Outstanding);

type Pending = { fields: DraftFields; changed: (keyof DraftFields)[] };

export type DraftSession = {
  /** The last draft known to be stored. */
  current(): StoredDraft;
  state(): "ready" | "saving" | "uncertain" | "stale";
  outstanding(): Outstanding;
  /** Fields that were sent, or are being sent, and may or may not be stored. */
  unconfirmed(): (keyof DraftFields)[];
  /** Takes edits into the session without sending anything. */
  edit(changes: Record<string, unknown>): DraftViolation[];
  /** `changes` are fields to change. Unchanged fields are left out. */
  save(changes: Record<string, unknown>, options?: { cancelled?: () => boolean }): Promise<SaveDraftResult>;
  reconcile(): Promise<ReconcileResult>;
};

/**
 * An edit as it will be read once written as JSON, which leaves out `undefined` and
 * functions. Undefined when that leaves nothing said.
 */
export function said(value: unknown): unknown {
  if (value === undefined || typeof value === "function" || typeof value === "symbol") return undefined;
  if (!isPlainObject(value)) return value;
  const all = Object.entries(value);
  const kept = all.flatMap(([name, item]) => {
    const read = said(item);
    return read === undefined ? [] : [[name, read] as const];
  });
  return all.length > 0 && kept.length === 0 ? undefined : Object.fromEntries(kept);
}

/** One editing session on one athlete's draft, started from a fetched draft. */
export function openDraftSession(backend: DraftBackend, ownerUserId: string, draft: StoredDraft): DraftSession {
  let stored = draft;
  /** The draft as the athlete wants it: what is stored plus every accepted edit. */
  let intended: DraftFields = draft.fields;
  const held: Record<string, unknown> = {};
  let state: ReturnType<DraftSession["state"]> = "ready";
  let pending: Pending | null = null;
  /**
   * Fields of a request that a read did not find. It may still arrive, so they are not
   * settled, even where they equal what is stored, until a later save takes the revision.
   */
  const unsettled = new Set<keyof DraftFields>();
  let reconciling: Promise<ReconcileResult> | null = null;
  /** Fields of the request that is out now. */
  let sending: (keyof DraftFields)[] = [];
  /** Fields of a save refused as stale: still wanted, though they will not be sent from here. */
  const contested = new Set<keyof DraftFields>();

  const unconfirmed = () => {
    const names = new Set([...unsettled, ...sending, ...(pending?.changed ?? [])]);
    return DRAFT_FIELD_NAMES.filter((name) => names.has(name));
  };

  // An unconfirmed field counts even when it equals what is stored: the athlete may have
  // changed it back, and the request still out would undo that.
  const unsaved = (): Partial<DraftFields> => {
    const open = new Set([...unconfirmed(), ...contested]);
    return Object.fromEntries(
      DRAFT_FIELD_NAMES.filter((name) => open.has(name) || !sameFields(stored.fields[name], intended[name])).map(
        (name) => [name, intended[name]]
      )
    ) as Partial<DraftFields>;
  };
  const outstanding = (): Outstanding => ({ unsaved: unsaved(), held: { ...held } });

  /** Keeps refused input. Design controls add to those already held. */
  function hold(name: string, value: unknown) {
    held[name] = name === "design_settings" ? mergeControls(held[name], value) : value;
  }

  /**
   * Takes edits into the session. A partial design change is applied to the design the
   * athlete already intends, so it never undoes an earlier one.
   */
  function take(input: Record<string, unknown>): DraftViolation[] {
    const violations: DraftViolation[] = [];
    const usable: Record<string, unknown> = {};
    if (!isPlainObject(input)) return [{ field: "", code: "wrong-type" }];
    for (const [name, given] of Object.entries(input)) {
      const value = said(given);
      if (value === undefined) continue;
      // What may be kept for the athlete: the input without a part that is not controls.
      let holdable = value;
      // A design change that is not made of controls is not something an athlete typed.
      // It is reported and dropped here, so that it cannot displace controls already held.
      if (name === "design_settings") {
        if (!isPlainObject(value)) {
          violations.push({ field: name, code: "not-an-object" });
          continue;
        }
        // The checks still see an unreadable layout, because a look change that came with
        // it depends on it. It is only never held.
        if ("layout" in value && !isPlainObject(value.layout)) {
          const { layout: _layout, ...rest } = value;
          void _layout;
          holdable = rest;
        }
      }
      if (allFinite(holdable)) usable[name] = value;
      else {
        hold(name, holdable);
        violations.push({ field: name, code: "out-of-range" });
      }
    }
    const kept = (name: string) => {
      const value = usable[name];
      if (name !== "design_settings" || !isPlainObject(value) || !("layout" in value) || isPlainObject(value.layout)) {
        return value;
      }
      const { layout: _layout, ...rest } = value;
      void _layout;
      return rest;
    };
    const patch = applyDraftPatch(intended, JSON.stringify(usable), { ownerUserId });
    // The whole change was refused, for instance over a field nobody may set. Nothing of it
    // is sent, and what the athlete typed in the ordinary fields is still kept.
    if (!patch.ok) {
      for (const name of DRAFT_FIELD_NAMES) if (name in usable) hold(name, kept(name));
      return [...violations, ...patch.violations];
    }

    intended = patch.value;
    const refused = new Set(patch.rejectedPaths.map((path) => path.split(/[.[]/)[0]));
    for (const name of Object.keys(usable)) {
      if (name === "design_settings") {
        const controls = heldControls(held[name], kept(name), patch.rejectedPaths);
        if (controls === undefined) delete held[name];
        else held[name] = controls;
      } else if (refused.has(name)) held[name] = usable[name];
      else delete held[name];
    }
    return [...violations, ...patch.rejected];
  }

  /**
   * The database refused these: stop sending them, but keep them for the athlete. Returns
   * the violations that still apply, leaving out those about a value since replaced.
   * A refusal says nothing about an earlier unconfirmed request, so that stays unconfirmed.
   */
  function setAside(changes: Partial<DraftFields>, violations: DraftViolation[]): DraftViolation[] {
    const superseded = new Set<string>();
    const named = violations.map((violation) => violation.field.split(/[.[]/)[0]);
    const keys = Object.keys(changes) as (keyof DraftFields)[];
    const refused = keys.filter((name) => named.includes(name));
    for (const name of refused.length > 0 ? refused : keys) {
      // A newer accepted edit made meanwhile stays where it is.
      if (!sameFields(intended[name], changes[name])) {
        superseded.add(name);
        continue;
      }
      intended = { ...intended, [name]: stored.fields[name] };
      // Anything already held for the field was typed later than what was sent.
      if (name === "design_settings") held[name] = mergeControls(changes[name], held[name]);
      else if (!(name in held)) held[name] = changes[name];
      else superseded.add(name);
    }
    return violations.filter((violation) => !superseded.has(violation.field.split(/[.[]/)[0]));
  }

  async function send(
    changes: Partial<DraftFields>,
    rejected: DraftViolation[],
    cancelled?: () => boolean
  ): Promise<SaveDraftResult> {
    // Fixed now: `intended` may move on while the request is out.
    const sent: DraftFields = { ...stored.fields, ...changes };
    const who = await signedIn(backend);
    state = "ready";
    if (who === "unavailable") return { status: "unavailable", ...outstanding() };
    // Signing in as someone else must not carry this draft's text into their account.
    if (who === "signed-out") return { status: "signed-out", ...outstanding() };
    if (who.userId !== ownerUserId) return { status: "account-changed", ...outstanding() };
    // Asked last, with nothing awaited between this and the request.
    if (cancelled?.()) return { status: "cancelled", ...outstanding() };
    state = "saving";
    sending = Object.keys(changes) as (keyof DraftFields)[];

    const response = await ask(() =>
      who.rpc("save_profile_draft", {
        p_draft_id: stored.draftId,
        p_expected_revision: stored.revision,
        p_changes: changes,
      })
    );
    sending = [];

    if (response.error) {
      const known = await refusal(who, response);
      if (known) {
        state = "ready";
        if (known.status !== "invalid") return { ...known, ...outstanding() };
        const applying = setAside(changes, known.violations);
        return { status: "refused", violations: applying, ...outstanding() };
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
        stored = { draftId: stored.draftId, revision: outcome.revision, fields: sent };
        unsettled.clear();
        state = "ready";
        return { status: "saved", draft: stored, rejected, ...outstanding() };
      case "conflict":
        for (const name of Object.keys(changes) as (keyof DraftFields)[]) contested.add(name);
        state = "stale";
        return { status: "stale", ...outstanding() };
      case "rejected":
        state = "ready";
        setAside(changes, []);
        return { status: "refused", violations: [], ...outstanding() };
      default:
        pending = { fields: sent, changed: Object.keys(changes) as (keyof DraftFields)[] };
        state = "uncertain";
        return { status: "uncertain", ...outstanding() };
    }
  }

  const session: DraftSession = {
    current: () => stored,
    state: () => state,
    outstanding,
    edit: take,
    unconfirmed,

    async save(input, options) {
      // Before anything else, so that no edit is dropped whatever the state.
      const violations = take(input);
      if (state === "saving") return { status: "busy", ...outstanding() };
      if (state === "stale") return { status: "stale", ...outstanding() };
      if (state === "uncertain") return { status: "uncertain", ...outstanding() };

      const changes = unsaved();
      if (Object.keys(changes).length === 0) {
        return violations.length > 0
          ? { status: "invalid", violations, ...outstanding() }
          : { status: "unchanged", ...outstanding() };
      }

      // Set before the first await, so a second call cannot slip past.
      state = "saving";
      try {
        return await send(changes, violations, options?.cancelled);
      } catch {
        sending = [];
        // Nothing above should throw. If it does, the request may have left.
        pending = { fields: { ...stored.fields, ...changes }, changed: Object.keys(changes) as (keyof DraftFields)[] };
        state = "uncertain";
        return { status: "uncertain", ...outstanding() };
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
    if (state !== "uncertain" || !pending) return { status: "nothing-to-reconcile", ...outstanding() };
    const { fields, changed } = pending;
    const who = await signedIn(backend);
    if (who === "signed-out") return { status: "signed-out", ...outstanding() };
    if (who === "unavailable") return { status: "uncertain", ...outstanding() };
    // Checked before reading, so that it is reported even when the read then fails.
    if (who.userId !== ownerUserId) return { status: "account-changed", ...outstanding() };
    const read = await readDraft(who);
    if (read.status === "signed-out") return { status: "signed-out", ...outstanding() };
    if (read.status === "unavailable") return { status: "uncertain", ...outstanding() };
    const replaced = read.status === "none" || read.draft.draftId !== stored.draftId;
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
      // Whether it was stored is not known, and nothing more will be sent from here.
      for (const name of changed) unsettled.add(name);
      pending = null;
      state = "stale";
      return { status: "stale", ...outstanding() };
    }
    stored = read.draft;
    if (verdict.status === "saved") unsettled.clear();
    else for (const name of changed) unsettled.add(name);
    pending = null;
    state = "ready";
    return { status: verdict.status === "saved" ? "saved" : "not-saved", draft: stored, ...outstanding() };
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

async function signedIn(backend: DraftBackend): Promise<DraftSignIn | "signed-out" | "unavailable"> {
  try {
    return (await backend.signIn()) ?? "signed-out";
  } catch {
    return "unavailable";
  }
}

/** Answers that prove nothing was written and say why. Null for every other error. */
async function refusal(who: DraftSignIn, response: BackendResponse) {
  const code = response.error?.code;
  if (code === "42501") {
    // Normally eligibility. The status says which, if it is that.
    const participation = await participationOf(who);
    return participation === "signed-out"
      ? { status: "signed-out" as const }
      : { status: "not-eligible" as const, participation };
  }
  if (isRejectedToken(code)) return { status: "signed-out" as const };
  // The Data API knows no such function: usually a database without M1.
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
export function allFinite(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || value === null) return true;
  return Object.values(value).every(allFinite);
}

/** Equal stored values, ignoring the order of object keys. */
export function sameFields(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => sameFields((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  );
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Design controls by path, `layout.cover` and the like. */
function controlsOf(value: unknown): Map<string, unknown> {
  const controls = new Map<string, unknown>();
  if (!isPlainObject(value)) return controls;
  for (const [key, item] of Object.entries(value)) {
    if (key === "layout" && isPlainObject(item)) {
      for (const [inner, nested] of Object.entries(item)) controls.set(`layout.${inner}`, nested);
    } else controls.set(key, item);
  }
  return controls;
}

function fromControls(controls: Map<string, unknown>): Record<string, unknown> | undefined {
  const value: Record<string, unknown> = {};
  const layout: Record<string, unknown> = {};
  for (const [path, item] of controls) {
    if (path.startsWith("layout.")) layout[path.slice("layout.".length)] = item;
    else value[path] = item;
  }
  if (Object.keys(layout).length > 0) value.layout = layout;
  return Object.keys(value).length > 0 ? value : undefined;
}

/** Later controls win; the others stay. A value that is not an object cannot be merged. */
function mergeControls(older: unknown, newer: unknown): unknown {
  if (newer === undefined) return older;
  if (!isPlainObject(older) || !isPlainObject(newer)) return isPlainObject(older) ? older : newer;
  return fromControls(new Map([...controlsOf(older), ...controlsOf(newer)]));
}

/**
 * What stays held after a design change: the controls it could not apply are added, and
 * only the controls it did apply are let go.
 */
function heldControls(held: unknown, input: unknown, rejected: string[]): unknown {
  const paths = rejected
    .filter((path) => path.split(/[.[]/)[0] === "design_settings")
    .map((path) => path.slice("design_settings.".length).split("[")[0]);
  // The change as a whole could not be read.
  if (!isPlainObject(input) || paths.includes("")) return paths.length > 0 ? mergeControls(held, input) : held;

  const controls = controlsOf(held);
  for (const [path, value] of controlsOf(input)) {
    if (paths.includes(path) || paths.includes(path.split(".")[0])) controls.set(path, value);
    else controls.delete(path);
  }
  return fromControls(controls);
}

/** For comparing only. A draft has no photo hash until publishing exists. */
function toSnapshot(fields: DraftFields): ProfileSnapshot {
  return { ...fromDraftFields(fields), heroPhotoSha256: null };
}
