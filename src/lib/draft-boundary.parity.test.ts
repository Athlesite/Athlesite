/**
 * B2-S1 final checkpoint: a differential parity test of the Auth boundary against the INSTALLED Supabase auth-js.
 *
 * Why this exists. draft-boundary.ts must read a `/auth/v1/user` answer the way auth-js reads it (which field holds the
 * error code, which API versions make `code` a string code, which fields make a body an error). Twice a hand-written
 * restatement of those rules differed from the library in a corner (review 8: an empty `code`, the version pattern;
 * review 3: the `message` field). So the rules are now transcriptions that THIS FILE checks against the real library:
 *
 *   A. Tripwires, from the library's own source text: the version pattern, the fields it reads from an error body, and
 *      the error codes we act on, must match what is installed. A library upgrade that changes any of them fails here.
 *   B. The API-version predicate, for many header values, against what the real `GoTrueClient` does with them.
 *   C. A matrix of (status, API version, body) answers sent through the real `GoTrueClient.getUser(jwt)` and through our
 *      production check (`directTokenCheck`): the code both select must be the same, and our classification must be the
 *      one derived from what the library did, apart from the intentional differences below.
 *
 * Why the library's parser is not simply used in production: its `handleError` reads the body before it decides (so a
 * 401 whose body stalls would leave the draft shown), it reports an unparseable 200 and an empty 204 as
 * AuthRetryableFetchError status 0, the same as a network failure (so "the Auth server answered, unreadably" cannot be
 * told from "offline"), and the parser is reachable only through internal `dist/` paths.
 *
 * INTENTIONAL DIFFERENCES from the library (each is exercised below):
 *   D1  Any 5xx is "unavailable", its body unread. The library awaits the body first; once that read settles, a single
 *       `getUser` call returns a retryable error (AuthRetryableFetchError) for 500-504 and 520-530, and for any other 5xx
 *       (505, ...) whatever its ordinary error parser makes of the body (an API error, AuthUnknownError for a non-JSON
 *       body, AuthWeakPasswordError for a weak-password code, ...).
 *   D2  A documented signed-out code (bad_jwt, session_expired, user_not_found, user_banned, no_authorization,
 *       session_not_found) on a 4xx is "signed out". The library returns such an error and leaves the decision to its caller;
 *       only session_not_found becomes AuthSessionMissingError.
 *   D3  A 401 or 403 is "signed out" from its STATUS, before any body is read. The library reads the body first.
 *   D4  A documented transient code, or a 408 or 429, is "unavailable" (no answer about anyone).
 *   D5  Any other 4xx (a generic 404 included) is "untrusted": hidden, not taken as signed out, no stored-session hint.
 *   D6  A success is a FLAT user object naming a UUID and carrying none of the fields the library reads as an error.
 *       The library returns `data.user ?? data` whatever else the body holds.
 *   D7  A 200 the library cannot read (it throws, or reports AuthRetryableFetchError status 0) is "untrusted", not
 *       confusable with a network failure.
 *   D8  Any status other than 200 that is not an error status (201, 204, 3xx) is "untrusted".
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GoTrueClient } from "@supabase/auth-js";
import {
  answerIsVersioned,
  AUTH_API_VERSION,
  AUTH_API_VERSION_PATTERN,
  AUTH_ERROR_ENVELOPE,
  selectAuthErrorCode,
  SIGNED_OUT_AUTH_CODES,
  TRANSIENT_AUTH_CODES,
  type AuthBody,
  type AuthCheck,
} from "@/lib/draft-boundary";
import { directTokenCheck } from "@/lib/draft-backend";

const A = "3f2b8c1e-5d47-4a90-9e6b-0c1d2e3f4a5b";
const B = "9d1c7b6a-1111-4222-8333-444455556666";
const VERSION_HEADER = "x-supabase-api-version";
/** Written out here on purpose, apart from the production constant: the tripwire compares both with the library. */
const FIELDS_THE_LIBRARY_READS = ["code", "error", "error_code", "error_description", "message", "msg", "weak_password"];
/**
 * POLICY, written out here on purpose and apart from the production sets (final corrective pass, finding 3): which documented
 * codes mean "signed out" and which mean "try again later". `expected()` below uses THESE, so a code that drifts out of (or
 * into) a production set changes what production says but not what is expected, and the matrix fails. A deliberate policy
 * change must edit both this list and the production set, and the pin test says so.
 */
const SIGNED_OUT_CODES = new Set(["bad_jwt", "no_authorization", "session_expired", "session_not_found", "user_banned", "user_not_found"]);
const TRANSIENT_CODES = new Set(["hook_timeout", "hook_timeout_after_retry", "over_request_rate_limit", "request_timeout"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIBRARY_SOURCE = "node_modules/@supabase/auth-js/dist/module/lib";

// ── The real library, as the oracle ──────────────────────────────────────────

type Library =
  | { kind: "user"; user: unknown }
  | { kind: "session-missing" }
  | { kind: "api"; code: string | undefined; status: number; message: string }
  | { kind: "weak-password" }
  | { kind: "retryable"; status: number }
  | { kind: "unknown" }
  | { kind: "threw" }
  | { kind: "other"; name: string };

let respond: () => Response = () => new Response(null);
/** persistSession false: memory storage, no BroadcastChannel; nothing here can touch a browser. */
const library = new GoTrueClient({
  url: "https://project.example.invalid/auth/v1",
  headers: { apikey: "publishable-key" },
  fetch: (async () => respond()) as unknown as typeof fetch,
  persistSession: false,
  autoRefreshToken: false,
  detectSessionInUrl: false,
  storageKey: "b2-s1-parity",
});

/** What the installed auth-js does with an answer to `getUser(jwt)`. */
async function viaLibrary(make: () => Response): Promise<Library> {
  respond = make;
  try {
    const { data, error } = await library.getUser("jwt");
    if (!error) return { kind: "user", user: data.user };
    switch (error.name) {
      case "AuthApiError":
        return { kind: "api", code: (error as { code?: string }).code, status: error.status ?? 0, message: error.message };
      case "AuthSessionMissingError":
        return { kind: "session-missing" };
      case "AuthWeakPasswordError":
        return { kind: "weak-password" };
      case "AuthRetryableFetchError":
        return { kind: "retryable", status: error.status ?? 0 };
      case "AuthUnknownError":
        return { kind: "unknown" };
      default:
        return { kind: "other", name: error.name };
    }
  } catch {
    return { kind: "threw" };
  }
}

/** What our production check does with the same answer. */
const viaOurs = (make: () => Response | "network"): Promise<AuthCheck> =>
  directTokenCheck(
    (async () => {
      const answer = make();
      if (answer === "network") throw new TypeError("Failed to fetch");
      return answer;
    }) as unknown as typeof fetch,
    "https://project.example.invalid",
    "publishable-key"
  ).check("jwt");

const answerOf = (status: number, body: string | null, version: string | null) => () =>
  new Response(body, { status, headers: version === null ? {} : { [VERSION_HEADER]: version } });

/** The version and body as our parsers receive them: read from a real Response, exactly as production reads them. */
async function asReceived(make: () => Response): Promise<{ version: string | null; body: AuthBody }> {
  const response = make();
  let body: AuthBody;
  try {
    body = { readable: true, value: await response.json() };
  } catch {
    body = { readable: false };
  }
  return { version: make().headers.get(VERSION_HEADER), body };
}

// ── A. Tripwires, from the library's own source ──────────────────────────────

describe("tripwires: what the installed auth-js reads is what the boundary transcribes", () => {
  const fetchSource = readFileSync(`${LIBRARY_SOURCE}/fetch.js`, "utf8");

  test("the API version pattern is the library's own", () => {
    const helpers = readFileSync(`${LIBRARY_SOURCE}/helpers.js`, "utf8");
    const found = /const API_VERSION_REGEX = (\/.+\/[a-z]*);/.exec(helpers);
    assert.ok(found, "the library no longer defines API_VERSION_REGEX where it did: re-check parseResponseAPIVersion");
    assert.equal(AUTH_API_VERSION_PATTERN.toString(), found[1]);
    assert.match(readFileSync(`${LIBRARY_SOURCE}/constants.js`, "utf8"), new RegExp(`'${AUTH_API_VERSION}':\\s*\\{`), "2024-01-01 is a version the library knows");
  });

  test("the fields it reads from an error body are exactly the fields we treat as an error envelope", () => {
    const messageStart = fetchSource.indexOf("const _getErrorMessage");
    const handleStart = fetchSource.indexOf("export async function handleError");
    const handleEnd = fetchSource.indexOf("const _getRequestParams");
    assert.ok(messageStart >= 0 && handleStart > messageStart && handleEnd > handleStart, "fetch.js changed shape: re-check");
    const names = (source: string, variable: string) => [...source.matchAll(new RegExp(`\\b${variable}\\.([A-Za-z_]+)`, "g"))].map((match) => match[1]);
    const read = [...new Set([...names(fetchSource.slice(messageStart, handleStart), "e"), ...names(fetchSource.slice(handleStart, handleEnd), "data")])].sort();
    assert.deepEqual(read, FIELDS_THE_LIBRARY_READS, "the library reads a different set of fields from an error body: update AUTH_ERROR_ENVELOPE");
    assert.deepEqual([...AUTH_ERROR_ENVELOPE].sort(), FIELDS_THE_LIBRARY_READS);
  });

  test("every code we act on is a code the library documents", () => {
    const documented = new Set([...readFileSync(`${LIBRARY_SOURCE}/error-codes.d.ts`, "utf8").matchAll(/'([a-z_]+)'/g)].map((match) => match[1]));
    for (const code of [...SIGNED_OUT_AUTH_CODES, ...TRANSIENT_AUTH_CODES]) assert.ok(documented.has(code), `${code} is not in the library's ErrorCode`);
    for (const code of [...SIGNED_OUT_CODES, ...TRANSIENT_CODES]) assert.ok(documented.has(code), `${code} (the test's policy) is not in the library's ErrorCode`);
  });

  test("POLICY PIN: the production code sets are exactly the policy this test expects (a deliberate change edits both)", () => {
    assert.deepEqual([...SIGNED_OUT_AUTH_CODES].sort(), [...SIGNED_OUT_CODES].sort(), "the signed-out codes");
    assert.deepEqual([...TRANSIENT_AUTH_CODES].sort(), [...TRANSIENT_CODES].sort(), "the transient codes");
    assert.equal(SIGNED_OUT_CODES.size + TRANSIENT_CODES.size, 10);
    for (const code of SIGNED_OUT_CODES) assert.ok(!TRANSIENT_CODES.has(code), `${code} is in both`);
  });

  test("the library still turns session_not_found, and only it, into AuthSessionMissingError", async () => {
    assert.equal((await viaLibrary(answerOf(403, JSON.stringify({ code: "session_not_found" }), AUTH_API_VERSION))).kind, "session-missing");
    assert.equal((await viaLibrary(answerOf(403, JSON.stringify({ code: "bad_jwt" }), AUTH_API_VERSION))).kind, "api");
  });
});

// ── B. The API-version predicate ─────────────────────────────────────────────

describe("the API version predicate against the real library", () => {
  const VERSIONS = [
    "2024-01-01", "2024-01-02", "2024-12-31", "2025-01-01", "2023-12-31", "2000-01-01", "1999-12-31", "3000-01-01", "2999-12-31",
    "2024-02-29", "2024-02-30", "2024-02-31", "2024-04-31", "2024-00-01", "2024-13-01", "2024-01-00", "2024-01-32", "2024-1-1",
    "24-01-01", "20240101", "2024-01-01T00:00:00Z", "2024-01-01x", "garbage", "", "  ",
  ];
  test("for every header value, `code` is read by the library exactly when we say the answer is versioned", async () => {
    // With both fields present, the library's selection shows which field it chose: `code` only in a versioned answer.
    const body = JSON.stringify({ code: "bad_jwt", error_code: "request_timeout" });
    for (const version of VERSIONS) {
      const lib = await viaLibrary(answerOf(400, body, version));
      assert.equal(lib.kind, "api", version);
      const libraryReadsCode = lib.kind === "api" && lib.code === "bad_jwt";
      const received = (await asReceived(answerOf(400, body, version))).version;
      assert.equal(answerIsVersioned(received), libraryReadsCode, `header ${JSON.stringify(version)} (as received: ${JSON.stringify(received)})`);
    }
  });
});

// ── C. The matrix ────────────────────────────────────────────────────────────

const BODIES: string[] = [
  "", "{}", "null", "[]", "42", '"text"', "<html>proxy</html>",
  '{"code":"bad_jwt"}', '{"code":"session_not_found"}', '{"error_code":"session_not_found"}', '{"code":"user_not_found"}',
  '{"code":"session_expired"}', '{"code":"user_banned"}', '{"code":"no_authorization"}',
  '{"code":"","error_code":"bad_jwt"}', '{"code":400,"error_code":"bad_jwt"}', '{"code":400,"error_code":"request_timeout"}',
  '{"code":"over_request_rate_limit","error_code":"bad_jwt"}', '{"code":"bad_jwt","error_code":"request_timeout"}',
  '{"code":"validation_failed","error_code":"bad_jwt"}', '{"error_code":""}', '{"error_code":42}', '{"code":"request_timeout"}',
  '{"code":"weak_password","weak_password":{"reasons":["x"]}}', '{"weak_password":{"reasons":["x"]}}',
  '{"message":"gone"}', '{"msg":"gone"}', '{"error":"gone"}', '{"error_description":"gone"}',
  `{"id":"${A}"}`, `{"id":"${A}","aud":"authenticated","email":"athlete@example.invalid"}`,
  `{"id":"${B}","message":"refusal"}`, `{"id":"${B}","msg":"x"}`, `{"id":"${B}","error":"x"}`, `{"id":"${B}","error_description":"x"}`,
  `{"id":"${B}","code":"bad_jwt"}`, `{"id":"${B}","error_code":"x"}`, `{"id":"${B}","code":400}`, `{"id":"${B}","error":42}`,
  `{"id":"${B}","weak_password":{}}`, `{"user":{"id":"${A}"}}`, '{"id":"not-a-uuid"}', '{"id":42}',
  // Both a top-level id and a nested user (auth-js takes `data.user ?? data`: the nested one), in either direction, and
  // with an error field outside the wrapper (final corrective pass, finding 1: the matrix had never held both ids).
  `{"id":"${B}","user":{"id":"${A}"}}`, `{"id":"${A}","user":{"id":"${B}"}}`, `{"id":"${B}","user":{"id":"${A}"},"aud":"authenticated"}`,
  `{"user":{"id":"${A}"},"message":"x"}`, `{"id":"${B}","user":{}}`, `{"id":"${B}","user":"x"}`, `{"id":"${B}","user":0}`, `{"id":"${B}","user":null}`,
];
const STATUSES = [200, 201, 204, 302, 400, 401, 403, 404, 408, 429, 500, 503, 505];
const VERSIONS_IN_MATRIX: (string | null)[] = [null, "2024-01-01", "2023-12-31", "3000-01-01", "2999-12-31", "2024-02-31", "2024-13-01", "garbage", ""];

/** Which of the library's error fields a body carries, read by sending it to the library as an error (versioned, 400). */
async function libraryTakesAsError(body: string): Promise<boolean> {
  const lib = await viaLibrary(answerOf(400, body, AUTH_API_VERSION));
  if (lib.kind === "weak-password" || lib.kind === "session-missing") return true;
  if (lib.kind !== "api") return false;
  let reprinted: string | undefined;
  try {
    reprinted = JSON.stringify(JSON.parse(body));
  } catch {
    reprinted = undefined;
  }
  // A message field was read (the message is not just the body printed back), or a code was selected.
  return lib.code !== undefined || (reprinted !== undefined && lib.message !== reprinted);
}

/** What our check MUST say, derived from what the library did (and the intentional differences D1 to D8). */
function expected(status: number, lib: Library, parsed: { readable: boolean; value?: unknown }, errorInfo: boolean): AuthCheck["kind"] {
  if (status >= 500) return "unavailable"; // D1
  if (status === 401 || status === 403) return "signed-out"; // D3
  if (status >= 400) {
    const selected = lib.kind === "api" ? lib.code : lib.kind === "session-missing" ? "session_not_found" : undefined;
    if (selected !== undefined && SIGNED_OUT_CODES.has(selected)) return "signed-out"; // D2
    if ((selected !== undefined && TRANSIENT_CODES.has(selected)) || status === 408 || status === 429) return "unavailable"; // D4
    return "untrusted"; // D5
  }
  if (status !== 200) return "untrusted"; // D8
  if (lib.kind !== "user" || !parsed.readable) return "untrusted"; // D7
  const body = parsed.value as Record<string, unknown> | null;
  const flat = !(body && typeof body === "object" && (body as { user?: unknown }).user != null);
  const carriesField = body !== null && typeof body === "object" && FIELDS_THE_LIBRARY_READS.some((field) => field in body);
  if (errorInfo || carriesField || !flat) return "untrusted"; // D6
  const id = lib.user && typeof lib.user === "object" ? (lib.user as { id?: unknown }).id : undefined;
  return typeof id === "string" && UUID.test(id) ? "authenticated" : "untrusted";
}

describe("the matrix: the installed library and our production check, over (status, version, body)", () => {
  test("the selected error code is the library's, and the classification follows from what the library did", async () => {
    let cases = 0;
    const disagreements: string[] = [];
    for (const status of STATUSES) {
      const bodies = status === 204 || status === 302 ? [null] : BODIES;
      for (const body of bodies) {
        const errorInfo = body === null ? false : await libraryTakesAsError(body);
        for (const version of VERSIONS_IN_MATRIX) {
          cases += 1;
          const make = answerOf(status, body, version);
          const label = `${status} ${JSON.stringify(version)} ${JSON.stringify(body)}`;
          const lib = await viaLibrary(make);
          const received = await asReceived(make);
          const ours = await viaOurs(make);

          // 1. Code selection: wherever the library selected a code, so did we, the same one (an empty string included).
          const selectedByUs = selectAuthErrorCode(received.body, received.version);
          if (lib.kind === "api" && selectedByUs !== lib.code) {
            disagreements.push(`${label}: we select ${JSON.stringify(selectedByUs)}, the library ${JSON.stringify(lib.code)}`);
          }
          // AuthSessionMissingError carries no `code` of its own: it is what the library makes of the code session_not_found.
          if (lib.kind === "session-missing" && selectedByUs !== "session_not_found") {
            disagreements.push(`${label}: the library read session_not_found, we select ${JSON.stringify(selectedByUs)}`);
          }
          if (!received.body.readable && selectedByUs !== undefined) disagreements.push(`${label}: a code from an unreadable body`);
          // The specialised weak-password result (final corrective pass, finding 3: it used to be skipped). The library makes
          // it only from the code "weak_password" or, with no code (or an empty one), from legacy `weak_password.reasons`:
          // so whenever it did, we selected that code or none; and whenever we selected "weak_password", it did.
          if (lib.kind === "weak-password" && selectedByUs !== undefined && selectedByUs !== "" && selectedByUs !== "weak_password") {
            disagreements.push(`${label}: the library made a weak-password error, we select ${JSON.stringify(selectedByUs)}`);
          }
          if (selectedByUs === "weak_password" && (lib.kind === "api" || lib.kind === "session-missing")) {
            disagreements.push(`${label}: we select weak_password, the library made ${lib.kind}`);
          }

          // 2. Classification, derived from the library's own behaviour.
          const wanted = expected(status, lib, received.body.readable ? { readable: true, value: received.body.value } : { readable: false }, errorInfo);
          if (ours.kind !== wanted) disagreements.push(`${label}: ours ${ours.kind}, expected ${wanted} (library ${lib.kind})`);

          // 3. An authenticated answer names the very account the library's user names.
          if (ours.kind === "authenticated") {
            const id = lib.kind === "user" && lib.user && typeof lib.user === "object" ? (lib.user as { id?: unknown }).id : undefined;
            if (ours.userId !== id) disagreements.push(`${label}: authenticated ${ours.userId}, library user ${String(id)}`);
          }
        }
      }
    }
    assert.ok(cases > 3000, `the matrix is not trivial (${cases} cases)`);
    assert.deepEqual(disagreements.slice(0, 15), [], `${disagreements.length} disagreements in ${cases} cases`);
  });

  test("no answer at all (network, CORS, abort) is the library's retryable status 0 and our \"unavailable\"", async () => {
    respond = () => {
      throw new TypeError("Failed to fetch");
    };
    const { error } = await library.getUser("jwt");
    assert.equal(error?.name, "AuthRetryableFetchError");
    assert.equal(error?.status, 0);
    assert.equal((await viaOurs(() => "network")).kind, "unavailable");
  });
});

// ── Weak-password and rate-limit answers, explicitly ─────────────────────────

describe("explicit: weak-password and rate-limit answers, against the library", () => {
  const V = AUTH_API_VERSION;
  const reasons = { weak_password: { reasons: ["length"] } };
  // [name, status, body, version, the library's result, the selected code, ours]. The selected code is written out here, not
  // derived: it is what WE must select, always asserted, and also what the library selected whenever it made an API error
  // (S1 recheck note A: the weak-password rows used to skip our selection, so a selector returning nothing passed).
  const rows: [string, number, object, string | null, Library["kind"], string | undefined, AuthCheck["kind"]][] = [
    ["modern code weak_password (versioned)", 400, { code: "weak_password", ...reasons }, V, "weak-password", "weak_password", "untrusted"],
    ["modern code weak_password, unversioned: the string code is not read, the legacy reasons are", 400, { code: "weak_password", ...reasons }, null, "weak-password", undefined, "untrusted"],
    ["legacy reasons, no code", 400, reasons, V, "weak-password", undefined, "untrusted"],
    ["legacy error_code weak_password", 422, { error_code: "weak_password", ...reasons }, null, "weak-password", "weak_password", "untrusted"],
    ["code weak_password without reasons", 422, { code: "weak_password" }, V, "weak-password", "weak_password", "untrusted"],
    ["reasons that are not strings are no weak-password error", 400, { weak_password: { reasons: [1] } }, V, "api", undefined, "untrusted"],
    ["a weak-password code does not make a 401 anything but signed out", 401, { code: "weak_password", ...reasons }, V, "weak-password", "weak_password", "signed-out"],
    // Rate limits.
    ["versioned 429 over_request_rate_limit", 429, { code: "over_request_rate_limit" }, V, "api", "over_request_rate_limit", "unavailable"],
    ["versioned 400 over_request_rate_limit", 400, { code: "over_request_rate_limit" }, V, "api", "over_request_rate_limit", "unavailable"],
    ["unversioned error_code over_request_rate_limit", 400, { error_code: "over_request_rate_limit" }, null, "api", "over_request_rate_limit", "unavailable"],
    ["unversioned: a string code is not read, so a 400 is untrusted", 400, { code: "over_request_rate_limit" }, null, "api", undefined, "untrusted"],
    ["a 429 with no code", 429, { message: "slow down" }, V, "api", undefined, "unavailable"],
    ["a 401 naming a rate limit is still signed out, from its status", 401, { code: "over_request_rate_limit" }, V, "api", "over_request_rate_limit", "signed-out"],
    ["an empty versioned code beside a rate-limit error_code is no rate limit", 400, { code: "", error_code: "over_request_rate_limit" }, V, "api", "", "untrusted"],
    ["a rate-limit error_code beside a documented versioned code: the code wins", 400, { code: "bad_jwt", error_code: "over_request_rate_limit" }, V, "api", "bad_jwt", "signed-out"],
  ];
  for (const [name, status, body, version, libraryKind, selected, oursKind] of rows) {
    test(name, async () => {
      const make = answerOf(status, JSON.stringify(body), version);
      const lib = await viaLibrary(make);
      assert.equal(lib.kind, libraryKind, "the library");
      if (lib.kind === "api") assert.equal(lib.code, selected, "the code the library selected");
      const received = await asReceived(make);
      assert.equal(selectAuthErrorCode(received.body, received.version), selected, "the code we select");
      assert.equal((await viaOurs(make)).kind, oursKind, "ours");
    });
  }
});

// ── The intentional differences, each shown against the library ─────────────

describe("the intentional differences, each demonstrated", () => {
  const V = AUTH_API_VERSION;
  const rows: [string, string, number, string | null, string | null, Library["kind"], AuthCheck["kind"]][] = [
    ["D1", "an unlisted 5xx", 505, JSON.stringify({ code: "x" }), V, "api", "unavailable"],
    ["D1", "a listed 5xx", 503, "<html>", null, "retryable", "unavailable"],
    ["D2", "400 with a documented signed-out code", 400, JSON.stringify({ code: "bad_jwt" }), V, "api", "signed-out"],
    ["D2", "404 user_not_found", 404, JSON.stringify({ code: "user_not_found" }), V, "api", "signed-out"],
    ["D3", "401 whose body names a transient code", 401, JSON.stringify({ code: "request_timeout" }), V, "api", "signed-out"],
    ["D3", "403 with an unreadable body", 403, "<html>", null, "unknown", "signed-out"],
    ["D4", "429 with no body", 429, "", null, "unknown", "unavailable"],
    ["D4", "400 request_timeout", 400, JSON.stringify({ code: "request_timeout" }), V, "api", "unavailable"],
    ["D5", "a generic 404", 404, JSON.stringify({ message: "Not Found" }), V, "api", "untrusted"],
    ["D6", "a success wrapped as {user}", 200, JSON.stringify({ user: { id: A } }), V, "user", "untrusted"],
    ["D6", "a success carrying a message", 200, JSON.stringify({ id: B, message: "refusal" }), V, "user", "untrusted"],
    ["D6", "a success with an error code beside an id", 200, JSON.stringify({ id: B, code: "bad_jwt" }), V, "user", "untrusted"],
    ["D7", "an unparseable 200 (the library: same as offline)", 200, "<html>", V, "retryable", "untrusted"],
    ["D7", "a 200 with JSON null (the library throws)", 200, "null", V, "threw", "untrusted"],
    ["D8", "a 201", 201, JSON.stringify({ id: A }), V, "user", "untrusted"],
    ["D8", "a 302", 302, null, null, "unknown", "untrusted"],
    ["=", "a plain success", 200, JSON.stringify({ id: A, aud: "authenticated" }), V, "user", "authenticated"],
  ];
  for (const [id, name, status, body, version, libraryKind, oursKind] of rows) {
    test(`${id}: ${name}`, async () => {
      assert.equal((await viaLibrary(answerOf(status, body, version))).kind, libraryKind, "the library");
      assert.equal((await viaOurs(answerOf(status, body, version))).kind, oursKind, "ours");
    });
  }
});
