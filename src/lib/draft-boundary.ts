/**
 * THE trust boundary of the private-draft layer (B2-S1): every answer from Supabase (the Auth server and the Data
 * API) and every sign-in event from the auth library becomes a typed outcome HERE, and only here. Nothing else in
 * the draft layer reads a raw response shape to decide anything.
 *
 * Used by draft-backend.ts, draft-client.ts, draft-identity.ts and draft-editor.ts only.
 *
 * Pure: no I/O, no state. Every function is table-tested in draft-boundary.test.ts.
 *
 * What each outcome lets the caller do (docs/proposals/b2-architecture-assessment.md, section 6):
 *   - an account is established ONLY by `{ kind: "authenticated" }` from the Auth server;
 *   - "signed-out" is a definite answer of nobody: it hides, and drops nothing;
 *   - "unavailable" is no answer at all (network, CORS, timeout, 5xx, rate limit): it neither hides nor confirms, except
 *     through the browser's stored session, which can only ever hide;
 *   - "untrusted" came but cannot be relied on (unreadable, malformed, impossible): it hides, drops nothing, and offers
 *     no stored-session hint.
 * Diagnostics keep the HTTP status and the documented error code only: never a body, a token or a user's data.
 */

import { classifyDraftSave, DRAFT_REVISION_CONFLICT_CODE } from "@/lib/profile-draft";

// The definite update failures of profile-update-decisions.ts (23505, 23514, 42501) are each classified below by name;
// draft-boundary.test.ts checks that every code that list accepts is classified as a proven refusal.

// ── Identifiers ──────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A UUID: the type of every Auth user id and every draft id. */
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

/** An Auth user id. Anything else names no account (B2 reviews 12 and 13). */
export const isUserId = isUuid;

/** A revision the database can hold: a positive 32-bit integer (B2 reviews 12 and 14). */
export const isStoredRevision = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 2_147_483_647;

// ── Sign-in events (reports) ─────────────────────────────────────────────────

/**
 * The account a sign-in event (the browser's stored session, or another tab's relayed snapshot) names: a UUID, or
 * nobody. A malformed id is nobody, which hides and drops nothing (B2 review 13). A report is never verification.
 */
export function parseReportId(raw: unknown): string | null {
  return isUserId(raw) ? raw : null;
}

// ── The Auth server: GET /auth/v1/user ───────────────────────────────────────

/** Sent on every direct check, so error bodies carry the documented `code` field. */
export const AUTH_API_VERSION = "2024-01-01";

/**
 * Documented Supabase Auth error codes (https://supabase.com/docs/guides/auth/debugging/error-codes) that mean the
 * token checked belongs to no usable session: the athlete is signed out, whatever the HTTP status says.
 */
export const SIGNED_OUT_AUTH_CODES: ReadonlySet<string> = new Set([
  "bad_jwt",
  "no_authorization",
  "session_not_found",
  "session_expired",
  "user_not_found",
  "user_banned",
]);

/** Documented codes that mean "try again later": no answer about anyone. */
export const TRANSIENT_AUTH_CODES: ReadonlySet<string> = new Set([
  "over_request_rate_limit",
  "request_timeout",
  "hook_timeout",
  "hook_timeout_after_retry",
]);

/** What may be kept for diagnosis: never a body, a token or a user's data. */
export type AuthDetail = { status: number; code?: string; reason: string };

export type AuthCheck =
  | { kind: "authenticated"; userId: string }
  | { kind: "signed-out"; detail: AuthDetail }
  | { kind: "unavailable"; detail: AuthDetail }
  | { kind: "untrusted"; detail: AuthDetail };

/** The body of an answer: parsed JSON, or a body that could not be read as JSON (empty, HTML, cut off). */
export type AuthBody = { readable: true; value: unknown } | { readable: false };

/**
 * auth-js 2.116.0's own pattern for an API version header (lib/helpers.js `API_VERSION_REGEX`): 2YYY-MM-DD, month 01 to
 * 12, day 01 to 31. A TRANSCRIPTION, not a second design: draft-boundary.parity.test.ts compares its source with the
 * installed library's, and its effect with the installed library's behaviour (B2-S1 final checkpoint, finding 8).
 */
export const AUTH_API_VERSION_PATTERN = /^2[0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|1[0-9]|2[0-9]|3[0-1])$/i;

/**
 * Whether an answer advertises API version 2024-01-01 or later, so that its error `code` is a string code: auth-js's
 * `parseResponseAPIVersion` (no header, an empty one, or one the pattern rejects is no version; otherwise a date, read
 * the same way) and the `>= 2024-01-01` comparison in `handleError`.
 */
export function answerIsVersioned(apiVersion: string | null): boolean {
  if (!apiVersion || !AUTH_API_VERSION_PATTERN.test(apiVersion)) return false;
  return new Date(`${apiVersion}T00:00:00.0Z`).getTime() >= Date.parse(`${AUTH_API_VERSION}T00:00:00.0Z`);
}

/**
 * The error code of an Auth error body, selected exactly as auth-js 2.116.0 does (lib/fetch.js `handleError`): in a
 * versioned answer, a string `code` (an EMPTY one too: that is then the code, an unrecognised one, and `error_code` is
 * not consulted); otherwise a string `error_code`. Anything else (a numeric legacy `code`, no field) is no code.
 * Checked against the installed library by draft-boundary.parity.test.ts (B2-S1 final checkpoint, finding 8).
 */
export function selectAuthErrorCode(body: AuthBody, apiVersion: string | null): string | undefined {
  if (!body.readable || typeof body.value !== "object" || body.value === null) return undefined;
  const { code, error_code: errorCode } = body.value as { code?: unknown; error_code?: unknown };
  if (answerIsVersioned(apiVersion) && typeof code === "string") return code;
  if (typeof errorCode === "string") return errorCode;
  return undefined;
}

/**
 * Every field auth-js reads from an Auth ERROR body: `code`, `error_code` and `weak_password` (lib/fetch.js
 * `handleError`), and `msg`, `message`, `error_description` and `error` (`_getErrorMessage`). A success body carrying
 * any of them is not a plain user, whatever id it also names (B2-S1 review 3 and final checkpoint, finding 3).
 * draft-boundary.parity.test.ts compares this list with the fields the installed library's source reads, so a field it
 * adds fails the build of the tests rather than going unnoticed.
 */
export const AUTH_ERROR_ENVELOPE = ["code", "error_code", "error", "error_description", "msg", "message", "weak_password"] as const;
const carriesError = (value: unknown) =>
  typeof value === "object" && value !== null && AUTH_ERROR_ENVELOPE.some((field) => field in (value as Record<string, unknown>));

/** A non-null `user` property: what auth-js's `data.user ?? data` takes as the user instead of the body itself. */
const hasWrappedUser = (value: unknown) => typeof value === "object" && value !== null && (value as { user?: unknown }).user != null;

/** A code worth keeping for diagnosis: only a documented one, never arbitrary text from a body (B2-S1 review 4). */
const documentedCode = (code: string | undefined) =>
  code !== undefined && (SIGNED_OUT_AUTH_CODES.has(code) || TRANSIENT_AUTH_CODES.has(code)) ? code : undefined;

/**
 * An answer from `GET /auth/v1/user`, classified (B2-S1). In order:
 *   1. 5xx                                   -> unavailable, its body unread (the server failed; auth-js awaits the body,
 *                                               then returns a retryable error for 500-504 and 520-530 and, for any other
 *                                               5xx, whatever its ordinary error parser makes of the body)
 *   2. a documented signed-out code, on 4xx -> signed-out, whatever the status (not merely 401/403)
 *   3. a documented transient code, 408, 429 -> unavailable
 *   4. 401 or 403 with no known code        -> signed-out (the HTTP meaning of both)
 *   5. any other 4xx (a generic 404 included) -> untrusted: hidden, NOT taken as signed out
 *   6. 200 with a FLAT user naming a UUID, and no error field and no non-null `user` beside the id -> authenticated;
 *      any other success or status -> untrusted
 * `apiVersion` is the answer's `x-supabase-api-version` header (null when absent): it decides which field holds the code.
 */
export function classifyAuthUserAnswer(status: number, body: AuthBody, apiVersion: string | null = null): AuthCheck {
  const code = selectAuthErrorCode(body, apiVersion);
  const kept = documentedCode(code);
  const detail = (reason: string): AuthDetail => (kept === undefined ? { status, reason } : { status, code: kept, reason });
  if (status >= 500 && status <= 599) return { kind: "unavailable", detail: detail("server error") };
  if (status >= 400 && status <= 499) {
    if (code !== undefined && SIGNED_OUT_AUTH_CODES.has(code)) return { kind: "signed-out", detail: detail("documented code") };
    if ((code !== undefined && TRANSIENT_AUTH_CODES.has(code)) || status === 408 || status === 429) {
      return { kind: "unavailable", detail: detail("try again later") };
    }
    if (status === 401 || status === 403) return { kind: "signed-out", detail: detail("refused") };
    return { kind: "untrusted", detail: detail("unexpected refusal") };
  }
  if (status !== 200) return { kind: "untrusted", detail: detail("unexpected status") };
  if (!body.readable) return { kind: "untrusted", detail: detail("unreadable body") };
  if (carriesError(body.value)) return { kind: "untrusted", detail: detail("an error envelope in a success") };
  // auth-js takes `data.user ?? data` as the user. A body with a non-null `user` is therefore a WRAPPED user, and the
  // top-level `id` beside it is not the user's: two identities in one answer, in either direction, name nobody we can
  // trust (final corrective pass, finding 1: `{ id: B, user: { id: A } }` used to authenticate B, where auth-js takes A).
  // A null or absent `user` leaves the flat body as the user, as it does for the library.
  if (hasWrappedUser(body.value)) return { kind: "untrusted", detail: detail("a wrapped user beside a top-level id") };
  const id = typeof body.value === "object" && body.value !== null ? (body.value as { id?: unknown }).id : undefined;
  return isUserId(id) ? { kind: "authenticated", userId: id } : { kind: "untrusted", detail: detail("names no account") };
}

/**
 * The request never got an answer: a network failure, a blocked or misconfigured origin (CORS looks the same), an
 * abort. No answer about anyone, so it can never establish or restore an account.
 */
export function authNetworkFailure(): AuthCheck {
  return { kind: "unavailable", detail: { status: 0, reason: "no answer" } };
}

/**
 * An auth-js `getUser` result (for a Supabase client given directly, as tests do). auth-js names its errors itself:
 * 401, 403 and a missing session are signed out; any other error is no answer. A success must name a UUID.
 */
export function classifyAuthLibraryAnswer(answer: {
  data: { user: { id?: unknown } | null } | null;
  error: { name?: string; status?: number } | null;
}): AuthCheck {
  const { data, error } = answer;
  if (error) {
    const status = typeof error.status === "number" ? error.status : 0;
    if (status === 401 || status === 403 || error.name === "AuthSessionMissingError") {
      return { kind: "signed-out", detail: { status, reason: "refused" } };
    }
    return { kind: "unavailable", detail: { status, reason: "library error" } };
  }
  if (!data || data.user === null) return { kind: "signed-out", detail: { status: 200, reason: "no user" } };
  // auth-js wraps the whole success body as the user, so an error envelope beside an id arrives here too. It has already
  // taken `data.user ?? data`, though: a wrapper, and whatever sat outside it, is gone before this function sees the user.
  // That is a limit of this path, which only tests use (`libraryTokenCheck`); production reads the raw body above.
  if (carriesError(data.user)) return { kind: "untrusted", detail: { status: 200, reason: "an error envelope in a success" } };
  const id = data.user?.id;
  return isUserId(id)
    ? { kind: "authenticated", userId: id }
    : { kind: "untrusted", detail: { status: 200, reason: "names no account" } };
}

/** The library failed on the answer itself (auth-js throws on an HTTP 200 with `null`): untrusted (B2 review 13). */
export function authLibraryFailure(): AuthCheck {
  return { kind: "untrusted", detail: { status: 0, reason: "library failed on the answer" } };
}

/**
 * A late answer (after the deadline), as the identity observer takes it: the account, null for signed out, undefined
 * for no answer, and `UNTRUSTED_LATE` (not a UUID: the observer hides and drops nothing) for an untrusted answer.
 */
export const UNTRUSTED_LATE = "untrusted";
export function lateIdentity(check: AuthCheck): string | null | undefined {
  switch (check.kind) {
    case "authenticated":
      return check.userId;
    case "signed-out":
      return null;
    case "unavailable":
      return undefined;
    case "untrusted":
      return UNTRUSTED_LATE;
  }
}

// ── The Data API ─────────────────────────────────────────────────────────────

/** One Data API answer, as the draft backend passes it on. A request that got no answer has no `code`. */
export type DataAnswer = {
  data: unknown;
  error: { code?: string; details?: string | null } | null;
  status?: number;
};

/**
 * THE Data API error contract (B2 Data API contract closure): each error code the draft layer acts on, what it means, and the
 * ONE HTTP status the Data API answers it with. Sources: the M1 SQL (`db/m1/02_private_drafts.sql`: PT409, 42501, 23514,
 * 23505) and PostgREST's error reference (a custom PTxyz -> xyz; 42501 -> 403 for an authenticated request, 401 otherwise;
 * 23505 -> 409; any other SQLSTATE, 23514 included, -> 400; PGRST301 and PGRST303, the JWT, -> 401; PGRST202, no such
 * function, -> 404). Every request here carries the checked token, so it is authenticated: a 42501 at 401 is not "not
 * eligible". A code with any other status is not the database's answer and means nothing (`unknown`); any 401 still hides.
 */
const ERROR_CONTRACT: ReadonlyMap<string, { status: number; error: Exclude<DataError, { kind: "unknown" | "invalid" }> | "invalid" }> = new Map([
  ["PGRST301", { status: 401, error: { kind: "token-refused", proven: true } }],
  ["PGRST303", { status: 401, error: { kind: "token-refused", proven: true } }],
  [DRAFT_REVISION_CONFLICT_CODE, { status: 409, error: { kind: "conflict" } }],
  ["42501", { status: 403, error: { kind: "not-eligible" } }],
  ["PGRST202", { status: 404, error: { kind: "not-available" } }],
  ["23514", { status: 400, error: "invalid" }],
  ["23505", { status: 409, error: { kind: "unique-violation" } }],
]);

/**
 * A Data API error, classified. `proven` marks a refusal the code proves happened before anything ran (so a write
 * cannot have been stored); an uncoded 401 refuses the token (hide) but proves nothing about a write (B2 review 14).
 */
export type DataError =
  | { kind: "token-refused"; proven: boolean }
  | { kind: "conflict" }
  | { kind: "not-eligible" }
  | { kind: "not-available" }
  | { kind: "invalid"; details: string | null }
  | { kind: "unique-violation" }
  | { kind: "unknown" };

/**
 * A Data API error, classified by the contract above: a known code counts only at ITS status (Data API contract closure, G1
 * and G2). "Not eligible" is normally eligibility (the caller looks up which, draft-client.ts); "not available" is usually a
 * database without M1. An uncoded 401 refuses the token without proving anything; everything else is unknown.
 */
export function classifyDataError(answer: DataAnswer): DataError | null {
  if (!answer.error) return null;
  const code = answer.error.code ?? undefined;
  if (code === undefined && answer.status === 401) return { kind: "token-refused", proven: false };
  const contract = code === undefined ? undefined : ERROR_CONTRACT.get(code);
  if (!contract || answer.status !== contract.status) return { kind: "unknown" };
  return contract.error === "invalid" ? { kind: "invalid", details: answer.error.details ?? null } : contract.error;
}

/**
 * Whether a Data API answer refused the access token: whoever it was checked for is signed out, so the draft hides. ANY
 * error with HTTP 401 counts, whatever its code (B2-S1 review 1: a 401 with `PGRST302` used to leave the draft shown, as
 * before S1 it did not). Whether the refusal proves a write was not stored is a separate question (`proven`).
 */
export function refusesToken(answer: DataAnswer): boolean {
  return (answer.error !== null && answer.status === 401) || classifyDataError(answer)?.kind === "token-refused";
}

/** A refusal that proves nothing was written. */
function provenRefusal(error: DataError): boolean {
  return error.kind !== "unknown" && !(error.kind === "token-refused" && !error.proven);
}

/**
 * What each write function can refuse with (the M1 SQL, plus the Data API's own refusals before anything runs: the token,
 * PGRST301/303; no such function, PGRST202). A refusal of any other kind did not come from that function: unknown (Data API
 * contract closure, G1: `save_profile_draft` never raises 23505, `create_profile_draft` never raises PT409). The STATUS of
 * each code is already checked by `classifyDataError`.
 */
type RefusalKind = Exclude<DataError, { kind: "unknown" }>["kind"];
const SAVE_REFUSALS: ReadonlySet<RefusalKind> = new Set(["conflict", "not-eligible", "invalid", "token-refused", "not-available"]);
const CREATE_REFUSALS: ReadonlySet<RefusalKind> = new Set(["not-eligible", "invalid", "unique-violation", "token-refused", "not-available"]);
const definiteRefusal = (error: DataError, allowed: ReadonlySet<RefusalKind>): error is Exclude<DataError, { kind: "unknown" }> =>
  provenRefusal(error) && allowed.has(error.kind as RefusalKind);

/**
 * A success body that is EXACTLY these keys (Data API contract closure, G3): the functions return `jsonb_build_object(...)`,
 * so their answer has no optional fields, and anything beside them (an error code, another account's id, a `created` flag on a
 * save) is not their answer. Key order is not meaning. An array, a string, a number or null is not an object.
 */
function exactObject(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key)) ? (value as Record<string, unknown>) : null;
}

/**
 * PostgREST's error body: `code` and `message` (both strings), and `details` and `hint` (strings or null; `minimal` verbosity
 * leaves them out). Nothing else. `message` is REQUIRED: a body without a string one is not PostgREST's, so its code proves nothing.
 */
const ERROR_BODY_KEYS = new Set(["code", "message", "details", "hint"]);
/**
 * The code and details of a PostgREST error body, or nothing when the body is not that shape (Data API contract closure: an error
 * body carrying a draft id, a revision, or non-string fields is not PostgREST's, so its code proves nothing). One reader for both
 * raw transports (`fromRpcHttp`, `fromDraftHttp`).
 */
function postgrestError(body: unknown): { code: string; details: string | null } | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const fields = body as Record<string, unknown>;
  if (!Object.keys(fields).every((key) => ERROR_BODY_KEYS.has(key))) return null;
  if (typeof fields.code !== "string" || fields.code === "") return null;
  // PostgREST's error body always carries a string `message`, at every verbosity (C1: this used to tolerate a missing one).
  if (typeof fields.message !== "string") return null;
  for (const key of ["details", "hint"]) if (fields[key] !== undefined && fields[key] !== null && typeof fields[key] !== "string") return null;
  return { code: fields.code, details: typeof fields.details === "string" ? fields.details : null };
}

/** The only status that confirms a write: the functions the draft layer calls all answer 200 (integrated review, finding 1). */
const CONFIRMING_STATUS = 200;

/**
 * An RPC's RAW HTTP answer, as the direct transport (draft-backend.ts `directDraftRpcs`) receives it, shaped as postgrest-js
 * 2.116.0 shapes it for the callers (`{ data, error, status }`), with three deliberate differences, each stricter:
 *   - only a 200 carries data: any other 2xx is no answer to a call whose functions all answer 200;
 *   - an unreadable body (cut off, stalled, not JSON) is no answer: an error with no code, so never a confirmation, and a 401
 *     without its body is still a refused token (as for the draft read);
 *   - a 404 is never rewritten into a success (postgrest-js turns a 404 with `[]` into a 200 with `[]`, and an empty 404 into a 204).
 * `text` is undefined when the body could not be read at all.
 */
export function fromRpcHttp(status: number, text: string | undefined): DataAnswer {
  if (text === undefined) return { data: null, error: { details: `the call answered ${status} with no readable body` }, status };
  if (status === CONFIRMING_STATUS) {
    if (text === "") return { data: null, error: null, status };
    try {
      return { data: JSON.parse(text), error: null, status };
    } catch {
      return { data: null, error: { details: `the call answered ${status} with a body that is not JSON` }, status };
    }
  }
  if (status < 400) return { data: null, error: { details: `the call answered ${status}` }, status };
  let value: unknown = null;
  try {
    value = JSON.parse(text);
  } catch {
    value = null;
  }
  // Only PostgREST's own error shape names a code (Data API contract closure); its status is judged by `classifyDataError`.
  const error = postgrestError(value);
  return { data: null, error: error ?? { details: `the call answered ${status}` }, status };
}

// Reads of `athlete_profile_drafts`

/**
 * The adapter's normalisation of the HTTP read (`.select(...).eq(owner).limit(2)`): "no draft" ONLY for a 200 with an
 * empty list; one item must be a row object; anything else (no body, `[null]`, two rows, a 204) is an error, never "no
 * draft" (B2 reviews 12 and 13).
 */
export function fromDraftList(answer: DataAnswer): DataAnswer {
  if (answer.error) return answer;
  if (!Array.isArray(answer.data) || answer.status !== 200) {
    return { data: null, error: { details: "the draft read returned no list" }, status: answer.status };
  }
  if (answer.data.length > 1) return { data: null, error: { code: "PGRST116", details: "more than one draft" }, status: 406 };
  if (answer.data.length === 0) return { data: null, error: null, status: 200 };
  const [row] = answer.data as unknown[];
  if (typeof row !== "object" || row === null || Array.isArray(row)) {
    return { data: null, error: { details: "the draft read returned no row" }, status: answer.status };
  }
  return { data: row, error: null, status: 200 };
}

/**
 * The draft read's RAW HTTP answer (B2-S1 review 5): classified from the real status, before any client library can
 * rewrite it. postgrest-js 2.116.0 turns a 404 whose body is `[]` into `{ status: 200, data: [], error: null }`
 * (PostgrestBuilder.ts, "Workaround for .../issues/295"), exactly a genuine zero-row answer, so "no draft" could be
 * forged by a 404. Here only a 200 reaches the list rules (`fromDraftList`); any other status is an error, with the
 * PostgREST code when the body has one (a refused token is still told apart).
 */
export function fromDraftHttp(status: number, body: AuthBody): DataAnswer {
  if (status === 200) {
    if (!body.readable) return { data: null, error: { details: "the draft read returned no readable body" }, status };
    return fromDraftList({ data: body.value, error: null, status: 200 });
  }
  // A status that is neither 200 nor an error status (1xx, 2xx such as 206, 3xx) is no answer to this read, and a code in
  // its body is not read: postgrest-js made such a response unusable, and a 206 carrying PGRST301 must not become a
  // proven refusal (B2-S1 final checkpoint, should-fix 1).
  if (status < 400) return { data: null, error: { details: `the draft read answered ${status}` }, status };
  // Only PostgREST's own error shape names a code (Data API contract closure); its status is judged by `classifyDataError`.
  const error = body.readable ? postgrestError(body.value) : null;
  return { data: null, error: error ?? { details: `the draft read answered ${status}` }, status };
}

export type DraftRead =
  | { kind: "none" }
  | { kind: "row"; draftId: string; revision: number; row: Record<string, unknown> }
  /** `proven`: the code proves the token was refused; an uncoded 401 is not proof. */
  | { kind: "token-refused"; proven: boolean }
  /** No usable answer: says nothing about whether a draft exists. */
  | { kind: "unusable" };

/**
 * A draft read, classified. "None" only for a plain success with no row (status 200, `data: null`); a row only with a
 * UUID draft id, a revision the database can hold, and EVERY column the read asked for (`columns`, as passed to the
 * request): a row missing one is not what was asked for, so it is no evidence of anything (B2-S1 review 6: the tab's
 * tracker cleared an unknown save on a row that `fetchDraft` rejected as incomplete).
 */
export function parseDraftRead(answer: DataAnswer, columns?: string): DraftRead {
  const error = classifyDataError(answer);
  if (error) return error.kind === "token-refused" ? { kind: "token-refused", proven: error.proven } : { kind: "unusable" };
  if (answer.data === null) return answer.status === 200 ? { kind: "none" } : { kind: "unusable" };
  if (typeof answer.data !== "object" || answer.data === undefined || Array.isArray(answer.data)) return { kind: "unusable" };
  const row = answer.data as Record<string, unknown>;
  if (!isUuid(row.draft_id) || !isStoredRevision(row.revision)) return { kind: "unusable" };
  const asked = (columns ?? "").split(",").map((name) => name.trim()).filter((name) => name !== "");
  if (asked.some((name) => row[name] === undefined)) return { kind: "unusable" };
  return { kind: "row", draftId: row.draft_id, revision: row.revision, row };
}

// Saves: save_profile_draft(p_draft_id, p_expected_revision, p_changes)

export type SaveAnswer =
  /** Stored: the save's own draft at the next revision. */
  | { kind: "saved"; draftId: string; revision: number }
  /** Refused before anything was written; `error` says why. */
  | { kind: "refused"; error: Exclude<DataError, { kind: "unknown" }> }
  /** May or may not have been stored: read it back, never resend it, never call it saved. */
  | { kind: "unknown" };

/**
 * A save's answer, classified once for both the draft session and the tab's tracker (B2 reviews 11 and 14), by the Data API
 * contract: saved only with status 200 and a body of EXACTLY `{draft_id, revision}`, its own draft id and exactly the next
 * revision (a revision the database can hold); refused only on a refusal `save_profile_draft` can give (conflict, not
 * eligible, invalid field, a refused token, no such function), each at its own status; everything else is unknown.
 */
export function parseSaveAnswer(sent: { draftId: unknown; expectedRevision: unknown }, answer: DataAnswer): SaveAnswer {
  const error = classifyDataError(answer);
  if (error) return definiteRefusal(error, SAVE_REFUSALS) ? { kind: "refused", error } : { kind: "unknown" };
  const { draftId, expectedRevision } = sent;
  const data = exactObject(answer.data, ["draft_id", "revision"]);
  if (
    answer.status === CONFIRMING_STATUS &&
    isUuid(draftId) &&
    isStoredRevision(expectedRevision) &&
    data &&
    data.draft_id === draftId &&
    isStoredRevision(data.revision) &&
    classifyDraftSave(expectedRevision, { kind: "row", revision: data.revision }).status === "saved"
  ) {
    return { kind: "saved", draftId, revision: data.revision };
  }
  return { kind: "unknown" };
}

// Creates: create_profile_draft(p_fields)

export type CreateAnswer =
  | { kind: "created" | "exists"; draftId: string; revision: number }
  | { kind: "refused"; error: Exclude<DataError, { kind: "unknown" }> }
  | { kind: "unknown" };

/**
 * A create's answer, classified by the Data API contract: created or exists only with status 200 and a body of EXACTLY
 * `{draft_id, revision, created}`, a UUID draft id, a stored revision and the flag, and a NEW draft only at revision 1 (the
 * column's default: Data API contract closure, G3); refused only on a refusal `create_profile_draft` can give (not eligible,
 * invalid field, username taken, a refused token, no such function), each at its own status.
 */
export function parseCreateAnswer(answer: DataAnswer): CreateAnswer {
  const error = classifyDataError(answer);
  if (error) return definiteRefusal(error, CREATE_REFUSALS) ? { kind: "refused", error } : { kind: "unknown" };
  const saved = exactObject(answer.data, ["draft_id", "revision", "created"]);
  if (
    answer.status !== CONFIRMING_STATUS ||
    !saved ||
    !isUuid(saved.draft_id) ||
    !isStoredRevision(saved.revision) ||
    typeof saved.created !== "boolean" ||
    (saved.created && saved.revision !== 1)
  ) {
    return { kind: "unknown" };
  }
  return { kind: saved.created ? "created" : "exists", draftId: saved.draft_id, revision: saved.revision };
}
