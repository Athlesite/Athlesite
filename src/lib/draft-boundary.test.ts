/**
 * B2-S1: the trust boundary, table by table. Every input shape a review round found (rounds 11 to 14), every
 * documented Auth error code used, and the disagreements between status and code.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  AUTH_API_VERSION,
  authNetworkFailure,
  classifyAuthLibraryAnswer,
  classifyAuthUserAnswer,
  classifyDataError,
  fromDraftHttp,
  fromDraftList,
  fromRpcHttp,
  isStoredRevision,
  isUuid,
  lateIdentity,
  parseCreateAnswer,
  parseDraftRead,
  parseReportId,
  parseSaveAnswer,
  refusesToken,
  SIGNED_OUT_AUTH_CODES,
  UNTRUSTED_LATE,
  type AuthBody,
  type DataAnswer,
} from "@/lib/draft-boundary";
import { PostgrestClient } from "@supabase/postgrest-js";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { directDraftRows, directTokenCheck, supabaseDraftBackend, type SupabaseLike } from "@/lib/draft-backend";
import { DRAFT_COLUMNS, fetchDraft, lookUpDraftParticipation, openDraftSession, storedUserOf, type DraftBackend } from "@/lib/draft-client";
import { newDraftFields } from "@/lib/draft-create";
import { createIdentityObserver } from "@/lib/draft-identity";
import { isDefiniteUpdateFailure } from "@/lib/profile-update-decisions";
import { documentedStatus } from "@/test-support/data-api-statuses";

const A = "3f2b8c1e-5d47-4a90-9e6b-0c1d2e3f4a5b";
const B = "9d1c7b6a-1111-4222-8333-444455556666";
const DRAFT = "00000000-0000-4000-8000-000000000000";
const json = (value: unknown): AuthBody => ({ readable: true, value });
const unreadable: AuthBody = { readable: false };

describe("identifiers", () => {
  test("UUIDs, revisions and report ids", () => {
    for (const [value, expected] of [[A, true], [A.toUpperCase(), true], ["not-a-uuid", false], ["", false], [undefined, false], [null, false], [1, false], [`${A} `, false]] as const) {
      assert.equal(isUuid(value), expected, String(value));
    }
    for (const [value, expected] of [[1, true], [2_147_483_647, true], [0, false], [-1, false], [2_147_483_648, false], [1.5, false], ["1", false], [Number.NaN, false], [Infinity, false]] as const) {
      assert.equal(isStoredRevision(value), expected, String(value));
    }
    for (const [raw, expected] of [[A, A], ["not-an-account", null], ["", null], [undefined, null], [null, null], [42, null], [{ id: A }, null]] as const) {
      assert.equal(parseReportId(raw), expected, JSON.stringify(raw));
    }
  });
});

describe("Auth: GET /auth/v1/user", () => {
  const SECRET = "eyJhbGciOiJIUzI1NiJ9.private-token-text";
  const cases: [string, number, AuthBody, "authenticated" | "signed-out" | "unavailable" | "untrusted"][] = [
    ["a user", 200, json({ id: A, email: "athlete@example.invalid" }), "authenticated"],
    ["upper-case UUID", 200, json({ id: A.toUpperCase() }), "authenticated"],
    ["empty object (round 12)", 200, json({}), "untrusted"],
    ["JSON null (round 13)", 200, json(null), "untrusted"],
    ["non-UUID id", 200, json({ id: "not-an-account" }), "untrusted"],
    ["unreadable 200 (round 14)", 200, unreadable, "untrusted"],
    ["a user with an error code beside it", 200, json({ code: "bad_jwt" }), "untrusted"],
    ["201 with a user", 201, json({ id: A }), "untrusted"],
    ["204", 204, unreadable, "untrusted"],
    ["redirect", 302, unreadable, "untrusted"],
    ["401, unreadable (round 14)", 401, unreadable, "signed-out"],
    ["401, legacy numeric code", 401, json({ code: 401, msg: "invalid JWT" }), "signed-out"],
    ["403 session_not_found (code)", 403, json({ code: "session_not_found", msg: SECRET }), "signed-out"],
    ["403 session_not_found (legacy error_code)", 403, json({ code: 403, error_code: "session_not_found" }), "signed-out"],
    ["403 bad_jwt", 403, json({ code: "bad_jwt" }), "signed-out"],
    ["400 bad_jwt: the code decides", 400, json({ code: "bad_jwt" }), "signed-out"],
    ["404 user_not_found: the code decides", 404, json({ code: "user_not_found" }), "signed-out"],
    ["400 session_expired", 400, json({ error_code: "session_expired" }), "signed-out"],
    ["403 user_banned", 403, json({ code: "user_banned" }), "signed-out"],
    ["400 no_authorization", 400, json({ code: "no_authorization" }), "signed-out"],
    ["a generic 404 is NOT signed out", 404, json({ message: "Not Found" }), "untrusted"],
    ["a generic 404, unreadable", 404, unreadable, "untrusted"],
    ["400 validation_failed", 400, json({ code: "validation_failed" }), "untrusted"],
    ["403 with an unhandled code (insufficient_aal): signed out by its status", 403, json({ code: "insufficient_aal" }), "signed-out"],
    ["429 rate limit (code)", 429, json({ code: "over_request_rate_limit" }), "unavailable"],
    ["429 unreadable", 429, unreadable, "unavailable"],
    ["408", 408, unreadable, "unavailable"],
    ["400 request_timeout", 400, json({ code: "request_timeout" }), "unavailable"],
    ["500", 500, json({ code: "unexpected_failure" }), "unavailable"],
    ["503 HTML from a proxy", 503, unreadable, "unavailable"],
    ["a server error wins over a signed-out code", 503, json({ code: "bad_jwt" }), "unavailable"],
  ];
  for (const [name, status, body, kind] of cases) {
    test(name, () => {
      // Every direct request sends the API version, so every answer to it advertises one (B2-S1 review 8).
      const check = classifyAuthUserAnswer(status, body, AUTH_API_VERSION);
      assert.equal(check.kind, kind);
      if (check.kind === "authenticated") assert.ok(isUuid(check.userId));
      // Diagnostics: the status and the documented code only, never a body, a token or a user's data.
      const kept = JSON.stringify(check);
      assert.ok(!kept.includes(SECRET) && !kept.includes("athlete@example.invalid"), kept);
    });
  }
  test("which field holds the code is chosen as auth-js does: by the advertised API version (B2-S1 review 8)", () => {
    const both = json({ code: "bad_jwt", error_code: "request_timeout" });
    assert.equal(classifyAuthUserAnswer(400, both, AUTH_API_VERSION).kind, "signed-out", "versioned: `code` (bad_jwt)");
    assert.equal(classifyAuthUserAnswer(400, both, null).kind, "unavailable", "unversioned: `error_code` (request_timeout)");
    assert.equal(classifyAuthUserAnswer(400, json({ code: "bad_jwt" }), null).kind, "untrusted", "unversioned: a string `code` is not read");
    assert.equal(classifyAuthUserAnswer(400, json({ code: "bad_jwt" }), "2023-12-31").kind, "untrusted", "an older version is unversioned");
    assert.equal(classifyAuthUserAnswer(400, json({ code: "bad_jwt" }), "not-a-date").kind, "untrusted");
    assert.equal(classifyAuthUserAnswer(400, json({ code: 400, error_code: "bad_jwt" }), null).kind, "signed-out", "legacy body");
    assert.equal(classifyAuthUserAnswer(400, json({ code: 400, error_code: "bad_jwt" }), AUTH_API_VERSION).kind, "signed-out", "numeric `code` falls through");
  });

  test("every signed-out code is documented by Supabase (a typo would silently weaken the rule)", () => {
    for (const code of SIGNED_OUT_AUTH_CODES) assert.match(code, /^[a-z_]+$/);
    assert.deepEqual([...SIGNED_OUT_AUTH_CODES].sort(), ["bad_jwt", "no_authorization", "session_expired", "session_not_found", "user_banned", "user_not_found"]);
  });
  test("no answer at all (network, CORS) is unavailable, never an account", () => {
    assert.equal(authNetworkFailure().kind, "unavailable");
  });
  test("auth-js answers (a client given directly)", () => {
    assert.equal(classifyAuthLibraryAnswer({ data: { user: { id: A } }, error: null }).kind, "authenticated");
    assert.equal(classifyAuthLibraryAnswer({ data: { user: {} }, error: null }).kind, "untrusted");
    assert.equal(classifyAuthLibraryAnswer({ data: { user: null }, error: null }).kind, "signed-out");
    assert.equal(classifyAuthLibraryAnswer({ data: null, error: { status: 401 } }).kind, "signed-out");
    assert.equal(classifyAuthLibraryAnswer({ data: null, error: { name: "AuthSessionMissingError", status: 400 } }).kind, "signed-out");
    assert.equal(classifyAuthLibraryAnswer({ data: null, error: { name: "AuthRetryableFetchError", status: 0 } }).kind, "unavailable");
  });
  test("late answers keep their meaning", () => {
    assert.equal(lateIdentity({ kind: "authenticated", userId: A }), A);
    assert.equal(lateIdentity({ kind: "signed-out", detail: { status: 401, reason: "" } }), null);
    assert.equal(lateIdentity({ kind: "unavailable", detail: { status: 0, reason: "" } }), undefined);
    assert.equal(lateIdentity({ kind: "untrusted", detail: { status: 200, reason: "" } }), UNTRUSTED_LATE);
    assert.equal(isUuid(UNTRUSTED_LATE), false, "the observer must never take it for an account");
  });
});

describe("the direct Auth check, end to end", () => {
  type Seen = { url: string; init: RequestInit };
  const answering = (respond: () => Promise<Response> | Response) => {
    const seen: Seen[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return respond();
    }) as unknown as typeof fetch;
    return { seen, check: directTokenCheck(fetcher, "https://project.example.invalid", "publishable-key") };
  };
  /** A browser whose stored session names `stored`, checked by `checker`; its own auth-js must never check tokens. */
  const browser = (checker: ReturnType<typeof directTokenCheck>, stored = A, limitMs = 50) => {
    const touched: string[] = [];
    const client: SupabaseLike = {
      auth: {
        getSession: async () => ({ data: { session: { access_token: "token-of-the-session", user: { id: stored } } }, error: null }),
        getUser: async () => {
          touched.push("getUser");
          throw new Error("the browser's Auth client must not check tokens (it would sign the browser out)");
        },
      },
      rpc: () => {
        throw new Error("unused");
      },
      from: () => {
        throw new Error("unused");
      },
    };
    return { backend: supabaseDraftBackend(client, limitMs, checker), touched };
  };

  test("the request: the /user endpoint, the token, the public key, the API version, no cache, no cookies", async () => {
    const { seen, check } = answering(() => new Response(JSON.stringify({ id: A }), { status: 200 }));
    const { backend, touched } = browser(check);
    assert.equal((await backend.signIn())?.userId, A);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, "https://project.example.invalid/auth/v1/user");
    assert.deepEqual(seen[0].init.headers, {
      apikey: "publishable-key",
      Authorization: "Bearer token-of-the-session",
      "X-Supabase-Api-Version": AUTH_API_VERSION,
    });
    assert.equal(seen[0].init.cache, "no-store");
    assert.equal(seen[0].init.credentials, "omit");
    assert.deepEqual(touched, [], "the browser's own Auth client was never asked");
  });

  test("an old token's session_not_found signs nobody out: nothing but the one request is made", async () => {
    const { seen, check } = answering(() => new Response(JSON.stringify({ code: "session_not_found" }), { status: 403 }));
    const { backend, touched } = browser(check);
    assert.equal(await backend.signIn(), null);
    assert.equal(seen.length, 1);
    assert.deepEqual(touched, []);
  });

  test("a CORS or network failure gives no answer: only the stored session may hint, and it can never establish an account", async () => {
    const { check } = answering(() => Promise.reject(new TypeError("Failed to fetch")));
    const { backend } = browser(check, A);
    const failure = await backend.signIn().then(() => null, (error: unknown) => error);
    assert.equal(storedUserOf(failure), A, "offline: the stored session is a hint");
    // Through the observer: hidden after a sign-out, a report of A and a CORS failure do not restore A.
    const seen: string[] = [];
    const observer = createIdentityObserver(backend, () => undefined, (account) => seen.push(account));
    observer.reported(A);
    observer.reported(null);
    observer.reported(A); // unverified: hidden until the Auth server says so
    await observer.verify();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(observer.who(), null, "no answer never restores");
  });

  test("status and code disagreeing: the documented code decides; a generic 404 hides without signing out or hinting", async () => {
    const outcome = async (status: number, body: string) =>
      browser(answering(() => new Response(body, { status, headers: { "x-supabase-api-version": AUTH_API_VERSION } })).check).backend.signIn().then(
        (who) => (who === null ? "signed out" : who.userId === A ? "A" : "?"),
        (error: unknown) => (storedUserOf(error) === A ? "no answer (hint)" : "untrusted (no hint)")
      );
    assert.equal(await outcome(404, JSON.stringify({ code: "user_not_found" })), "signed out");
    assert.equal(await outcome(400, JSON.stringify({ error_code: "session_expired" })), "signed out");
    assert.equal(await outcome(404, JSON.stringify({ message: "Not Found" })), "untrusted (no hint)");
    assert.equal(await outcome(200, JSON.stringify({ code: "bad_jwt" })), "untrusted (no hint)");
    assert.equal(await outcome(429, JSON.stringify({ code: "over_request_rate_limit" })), "no answer (hint)");
  });

  test("a deadline: the late answer is classified the same way, and a late untrusted answer hides without dropping", async () => {
    for (const [late, expected] of [
      [new Response(JSON.stringify({ id: B }), { status: 200 }), B],
      [new Response("<html>gateway</html>", { status: 200 }), null],
      [new Response(JSON.stringify({ code: "session_not_found" }), { status: 403 }), null],
    ] as const) {
      let first = true;
      const { check } = answering(async () => {
        if (first) {
          first = false;
          return new Response(JSON.stringify({ id: A }), { status: 200 });
        }
        await new Promise((resolve) => setTimeout(resolve, 30));
        return late.clone();
      });
      const seen: string[] = [];
      const observer = createIdentityObserver(browser(check, A, 10).backend, () => undefined, (account) => seen.push(account));
      observer.reported(A);
      await observer.backend.signIn();
      assert.equal(observer.who(), A);
      seen.length = 0;
      await assert.rejects(observer.backend.signIn(), "out of time");
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(observer.who(), expected);
      if (expected === null) assert.deepEqual(seen, [], "hidden, nothing dropped");
    }
  });
});

describe("the Data API", () => {
  const answer = (data: unknown, error: DataAnswer["error"] = null, status = 200): DataAnswer => ({ data, error, status });
  test("errors", () => {
    const cases: [DataAnswer, string | null][] = [
      [answer({ id: 1 }), null],
      [answer(null, { code: "PGRST301" }, 401), "token-refused proven"],
      [answer(null, { code: "PGRST303" }, 401), "token-refused proven"],
      [answer(null, { details: "Unauthorized" }, 401), "token-refused unproven"],
      // CHANGED EXPECTATION (Data API contract closure): every request carries the checked token, so the database answers
      // "not eligible" with 403 (PostgREST: 42501 -> 403 when authenticated). A 42501 at 401 is not that answer. It still hides
      // (any 401 does: `refusesToken`), but it proves nothing.
      [answer(null, { code: "42501" }, 401), "unknown"],
      [answer(null, { code: "PT409" }, 409), "conflict"],
      [answer(null, { code: "42501" }, 403), "not-eligible"],
      [answer(null, { code: "PGRST202" }, 404), "not-available"],
      [answer(null, { code: "23514", details: "bio:too-long" }, 400), "invalid"],
      [answer(null, { code: "23505" }, 409), "unique-violation"],
      [answer(null, { code: "PGRST116" }, 406), "unknown"],
      [answer(null, {}, 0), "unknown"],
      [answer(null, { details: "Forbidden" }, 403), "unknown"],
    ];
    for (const [given, expected] of cases) {
      const error = classifyDataError(given);
      const got = error === null ? null : error.kind === "token-refused" ? `token-refused ${error.proven ? "proven" : "unproven"}` : error.kind;
      assert.equal(got, expected, JSON.stringify(given));
    }
    assert.equal(refusesToken(answer(null, { details: "Unauthorized" }, 401)), true, "an uncoded 401 hides (round 14)");
    assert.equal(refusesToken(answer(null, { code: "PGRST116" }, 406)), false);
  });
  test("every definite update failure the profile layer knows is a proven refusal of a save, AT ITS OWN STATUS", () => {
    // CHANGED (Data API contract closure): this test sent every code at 400; each now comes at the status the Data API gives
    // it, and 23505 is excluded for a save, because `save_profile_draft` never raises it (it is create's "username taken").
    for (const code of ["23514", "42501", "PT409", "PGRST301", "PGRST303", "PGRST202", "40001", "XX000", "PGRST116"]) {
      const kind = parseSaveAnswer({ draftId: DRAFT, expectedRevision: 1 }, answer(null, { code }, documentedStatus(code))).kind;
      if (isDefiniteUpdateFailure(code)) assert.equal(kind, "refused", code);
    }
    assert.equal(parseSaveAnswer({ draftId: DRAFT, expectedRevision: 1 }, answer(null, { code: "23505" }, 409)).kind, "unknown", "23505: not a save's refusal");
  });
  test("the adapter's list read (rounds 12 and 13)", () => {
    const row = { draft_id: DRAFT, revision: 1 };
    const cases: [DataAnswer, "none" | "row" | "error"][] = [
      [answer([]), "none"],
      [answer([row]), "row"],
      [answer([null]), "error"],
      [answer([1]), "error"],
      [answer([[]]), "error"],
      [answer(["row"]), "error"],
      [answer([row, row]), "error"],
      [answer(null), "error"], // a 200 with no body
      [answer(null, null, 204), "error"], // an empty 404, as the client reports it
      [answer([], null, 204), "error"],
      [answer({ draft_id: DRAFT }), "error"], // a single object is not a list
      [answer(null, { code: "PGRST301" }, 401), "error"],
    ];
    for (const [given, expected] of cases) {
      const normalised = fromDraftList(given);
      const got = normalised.error ? "error" : normalised.data === null ? "none" : "row";
      assert.equal(got, expected, JSON.stringify(given));
    }
  });
  test("draft reads (rounds 11 to 13)", () => {
    const cases: [DataAnswer, string][] = [
      [answer(null), "none"],
      [{ data: null, error: null }, "unusable"], // no status: never "none"
      [answer(null, null, 204), "unusable"],
      [answer({ draft_id: DRAFT, revision: 1 }), "row"],
      [answer({ draft_id: DRAFT, revision: 0 }), "unusable"],
      [answer({ draft_id: DRAFT, revision: 2_147_483_648 }), "unusable"],
      [answer({ draft_id: "not-a-draft", revision: 1 }), "unusable"],
      [answer({ revision: 7 }), "unusable"],
      [answer([{ draft_id: DRAFT, revision: 1 }]), "unusable"],
      [answer(null, { code: "PGRST301" }, 401), "token-refused proven"],
      [answer(null, { details: "Unauthorized" }, 401), "token-refused unproven"],
      [answer(null, { code: "PGRST116" }, 406), "unusable"],
    ];
    for (const [given, expected] of cases) {
      const read = parseDraftRead(given);
      const got = read.kind === "token-refused" ? `token-refused ${read.proven ? "proven" : "unproven"}` : read.kind;
      assert.equal(got, expected, JSON.stringify(given));
    }
  });
  test("save answers (rounds 11 and 14)", () => {
    const sent = { draftId: DRAFT, expectedRevision: 3 };
    const cases: [DataAnswer, string][] = [
      [answer({ draft_id: DRAFT, revision: 4 }), "saved"],
      [answer({ draft_id: DRAFT, revision: 5 }), "unknown"],
      [answer({ draft_id: DRAFT, revision: 3 }), "unknown"],
      [answer({ revision: 4 }), "unknown"], // no draft id (round 11)
      [answer({ draft_id: "00000000-0000-4000-8000-0000000000ff", revision: 4 }), "unknown"],
      [answer(null), "unknown"],
      [answer(null, { code: "PT409" }, 409), "refused conflict"],
      [answer(null, { code: "PGRST301" }, 401), "refused token-refused"],
      [answer(null, { details: "Unauthorized" }, 401), "unknown"], // uncoded 401 proves nothing (round 14)
      [answer(null, { code: "42501" }, 403), "refused not-eligible"],
      [answer(null, { code: "23514", details: "bio:too-long" }, 400), "refused invalid"],
      // CHANGED EXPECTATION (Data API contract closure): `save_profile_draft` never raises 23505, so it is no refusal of a save.
      [answer(null, { code: "23505" }, 409), "unknown"],
      [answer(null, { code: "PGRST202" }, 404), "refused not-available"],
      [answer(null, {}, 0), "unknown"],
    ];
    for (const [given, expected] of cases) {
      const parsed = parseSaveAnswer(sent, given);
      const got = parsed.kind === "refused" ? `refused ${parsed.error.kind}` : parsed.kind;
      assert.equal(got, expected, JSON.stringify(given));
    }
    assert.equal(parseSaveAnswer({ draftId: DRAFT, expectedRevision: 2_147_483_647 }, answer({ draft_id: DRAFT, revision: 2_147_483_648 })).kind, "unknown");
    assert.equal(parseSaveAnswer({ draftId: "not-a-draft", expectedRevision: 1 }, answer({ draft_id: "not-a-draft", revision: 2 })).kind, "unknown");
  });
  test("create answers", () => {
    const cases: [DataAnswer, string][] = [
      [answer({ draft_id: DRAFT, revision: 1, created: true }), "created"],
      [answer({ draft_id: DRAFT, revision: 1, created: false }), "exists"],
      [answer({ draft_id: DRAFT, revision: 1 }), "unknown"],
      [answer({ draft_id: DRAFT, revision: 0, created: true }), "unknown"],
      [answer({ draft_id: "new-1", revision: 1, created: true }), "unknown"],
      [answer(null), "unknown"],
      [answer(null, { code: "23505" }, 409), "refused unique-violation"],
      [answer(null, { code: "42501" }, 403), "refused not-eligible"],
      [answer(null, { details: "Unauthorized" }, 401), "unknown"],
    ];
    for (const [given, expected] of cases) {
      const parsed = parseCreateAnswer(given);
      const got = parsed.kind === "refused" ? `refused ${parsed.error.kind}` : parsed.kind;
      assert.equal(got, expected, JSON.stringify(given));
    }
  });
});

/** The B2-S1 focused review (Codex, 2026-12-17), findings 1-4, 6 and 7: each test failed on 9be5f71. */
describe("B2-S1 focused review findings", () => {
  test("1. a Data API 401 with any error, coded or not, hides; the save stays unknown", async () => {
    for (const code of ["PGRST302", "PGRST300", undefined]) {
      const inner: DraftBackend = {
        signIn: async () => ({
          userId: A,
          rpc: async () => ({ data: null, error: code === undefined ? { details: "Unauthorized" } : { code }, status: 401 }),
          draftRow: async () => ({ data: null, error: null, status: 200 }),
        }),
      };
      const seen: string[] = [];
      const observer = createIdentityObserver(inner, () => undefined, (account) => seen.push(account));
      observer.reported(A);
      const who = (await observer.backend.signIn())!;
      seen.length = 0;
      await who.rpc("save_profile_draft", { p_draft_id: DRAFT, p_expected_revision: 1 });
      assert.equal(observer.who(), null, `${String(code)}: hidden`);
      assert.deepEqual(seen, [], "nothing dropped");
      assert.equal(observer.writesUnsettled(A), true, `${String(code)}: no code here proves the save was refused before it ran`);
    }
  });

  test("2. /user sending 401 or 403 headers and then stalling the body is signed out, without waiting for the body", async () => {
    for (const status of [401, 403]) {
      const stalled = new ReadableStream({ start() {} }); // headers arrive; the body never does
      const fetcher = (async () => new Response(stalled, { status })) as unknown as typeof fetch;
      const client: SupabaseLike = {
        auth: {
          getSession: async () => ({ data: { session: { access_token: "token", user: { id: A } } }, error: null }),
          getUser: async () => {
            throw new Error("unused");
          },
        },
        rpc: () => {
          throw new Error("unused");
        },
        from: () => {
          throw new Error("unused");
        },
      };
      const backend = supabaseDraftBackend(client, 50, directTokenCheck(fetcher, "https://project.example.invalid", "key"));
      assert.equal(await backend.signIn(), null, `${status}: signed out, not "no answer" with the stored session as a hint`);
    }
  });

  test("3. a success body carrying an Auth error envelope names nobody, even with an id", () => {
    for (const body of [{ id: B, code: "bad_jwt" }, { id: B, error_code: "session_not_found" }, { id: B, error: "invalid_grant" }, { id: B, msg: "x" }]) {
      assert.equal(classifyAuthUserAnswer(200, json(body)).kind, "untrusted", JSON.stringify(body));
      assert.equal(classifyAuthLibraryAnswer({ data: { user: body }, error: null }).kind, "untrusted", `auth-js: ${JSON.stringify(body)}`);
    }
    assert.equal(classifyAuthUserAnswer(200, json({ id: B, aud: "authenticated", role: "authenticated" })).kind, "authenticated");
  });

  test("4. diagnostics keep only a documented code, never arbitrary text from the body", () => {
    const secret = "eyJhbGciOiJIUzI1NiJ9.athlete-private-value";
    const bodies = [
      { code: secret }, { error_code: secret }, { code: secret, error_code: secret },
      // The text of an error message is never kept either, in any field the library reads one from.
      { code: "bad_jwt", msg: secret }, { code: "bad_jwt", message: secret }, { code: "bad_jwt", error_description: secret }, { code: "bad_jwt", error: secret },
      { id: B, message: secret },
    ];
    // Both with the API version our request sends (so `code` is the field read) and without it (so `error_code` is).
    for (const version of [AUTH_API_VERSION, null]) {
      for (const body of bodies) {
        for (const status of [200, 400, 401, 403, 404, 429, 503]) {
          const kept = JSON.stringify(classifyAuthUserAnswer(status, json(body), version));
          assert.ok(!kept.includes(secret), `${status} ${JSON.stringify(version)} ${JSON.stringify(body)} kept ${kept}`);
        }
      }
    }
    // The modern field really is the one read when versioned: its documented code is kept, an undocumented one is not.
    const modern = classifyAuthUserAnswer(403, json({ code: secret }), AUTH_API_VERSION);
    assert.equal(modern.kind === "signed-out" && modern.detail.code, undefined, "an undocumented code is never kept");
    // A documented code is kept: the modern `code` (a versioned answer, as ours are) and the legacy `error_code`.
    for (const [body, version] of [[{ code: "session_not_found" }, AUTH_API_VERSION], [{ code: 403, error_code: "session_not_found" }, null]] as const) {
      const documented = classifyAuthUserAnswer(403, json(body), version);
      assert.equal(documented.kind === "signed-out" && documented.detail.code, "session_not_found", JSON.stringify(body));
    }
  });

  test("6. a read missing requested columns is no evidence: an unknown save stays unknown", async () => {
    let row: unknown = null;
    const inner: DraftBackend = {
      signIn: async () => ({
        userId: A,
        rpc: async () => {
          throw new Error("the answer was lost");
        },
        draftRow: async () => ({ data: row, error: null, status: 200 }),
      }),
    };
    const observer = createIdentityObserver(inner, () => undefined);
    observer.reported(A);
    const who = (await observer.backend.signIn())!;
    await who.rpc("save_profile_draft", { p_draft_id: DRAFT, p_expected_revision: 1 }).catch(() => undefined);
    row = { draft_id: DRAFT, revision: 2 }; // asked for bio too; it is missing
    await who.draftRow("draft_id, revision, bio");
    assert.equal(observer.writesUnsettled(A), true, "an incomplete row rules nothing out");
    row = { draft_id: DRAFT, revision: 2, bio: "stored" };
    await who.draftRow("draft_id, revision, bio");
    assert.equal(observer.writesUnsettled(A), false, "a complete row past the revision does");
    assert.equal(parseDraftRead({ data: { draft_id: DRAFT, revision: 2 }, error: null, status: 200 }, "draft_id, revision, bio").kind, "unusable");
  });

  describe("5. the draft read classifies the RAW HTTP status (postgrest-js rewrites a 404 with [] into a 200)", () => {
    const URL_BASE = "https://project.example.invalid";
    const ROW = { draft_id: DRAFT, revision: 1, ...newDraftFields({}) };
    type Answer = { status: number; body: string } | "network";
    const answers = (answer: Answer) => async () => (answer === "network" ? Promise.reject(new TypeError("Failed to fetch")) : new Response(answer.body, { status: answer.status }));
    /** A signed-in A whose draft reads are answered by `answer`, over the direct read. */
    const backendFor = (answer: Answer, seen: { url: string; init: RequestInit }[] = []) =>
      supabaseDraftBackend(
        {
          auth: {
            getSession: async () => ({ data: { session: { access_token: "token-of-a", user: { id: A } } }, error: null }),
            getUser: async () => {
              throw new Error("unused");
            },
          },
          rpc: () => {
            throw new Error("unused");
          },
          from: () => {
            throw new Error("the draft read must not go through the client library");
          },
        },
        50,
        { check: async () => ({ kind: "authenticated", userId: A }) },
        directDraftRows(
          (async (url: string, init: RequestInit) => ((seen.push({ url: String(url), init }), answers(answer)()))) as unknown as typeof fetch,
          URL_BASE,
          "publishable-key"
        )
      );

    test("reproduced: the installed client (postgrest-js 2.116.0) answers a 404 with [] exactly as a genuine empty 200", async () => {
      const through = async (status: number) => {
        const client = new PostgrestClient(`${URL_BASE}/rest/v1`, { fetch: async () => new Response("[]", { status }) });
        const answer = await client.from("athlete_profile_drafts").select("draft_id").eq("owner_user_id", A).limit(2);
        return { status: answer.status, data: answer.data, error: answer.error };
      };
      assert.deepEqual(await through(404), await through(200), "indistinguishable after the client: why the read is direct");
    });

    test("the request: one table, the owner filter, two rows at most, the pinned token, the public key and schema, no cache, no cookies", async () => {
      const seen: { url: string; init: RequestInit }[] = [];
      const withdraw = new AbortController();
      const who = (await backendFor({ status: 200, body: "[]" }, seen).signIn())!;
      await who.draftRow("draft_id, revision", withdraw.signal);
      assert.equal(seen.length, 1);
      const url = new URL(seen[0].url);
      assert.equal(`${url.origin}${url.pathname}`, `${URL_BASE}/rest/v1/athlete_profile_drafts`);
      assert.deepEqual([...url.searchParams], [["select", "draft_id,revision"], ["owner_user_id", `eq.${A}`], ["limit", "2"]]);
      assert.deepEqual(seen[0].init.headers, {
        apikey: "publishable-key",
        Authorization: "Bearer token-of-a",
        Accept: "application/json",
        "Accept-Profile": "public",
      });
      assert.equal(seen[0].init.method, "GET");
      assert.equal(seen[0].init.cache, "no-store");
      assert.equal(seen[0].init.credentials, "omit");
      const signal = seen[0].init.signal!;
      assert.equal(signal.aborted, false);
      withdraw.abort();
      assert.equal(signal.aborted, true, "withdrawing the read stops the request");
    });

    test("each answer, classified", async () => {
      const cases: [string, Answer, string][] = [
        ["404 with [] (the rewrite)", { status: 404, body: "[]" }, "unavailable"],
        ["a genuine zero-row result", { status: 200, body: "[]" }, "none"],
        ["one complete row", { status: 200, body: JSON.stringify([ROW]) }, "found"],
        ["[null]", { status: 200, body: "[null]" }, "unavailable"],
        ["two rows", { status: 200, body: JSON.stringify([ROW, ROW]) }, "unavailable"],
        ["a single object, not a list", { status: 200, body: JSON.stringify(ROW) }, "unavailable"],
        ["a row missing fields", { status: 200, body: JSON.stringify([{ draft_id: DRAFT, revision: 1 }]) }, "unavailable"],
        ["HTML from a proxy", { status: 200, body: "<html>" }, "unavailable"],
        ["200 with no body", { status: 200, body: "" }, "unavailable"],
        ["204", { status: 204, body: "" }, "unavailable"],
        ["206 with []", { status: 206, body: "[]" }, "unavailable"],
        ["404 with no body", { status: 404, body: "" }, "unavailable"],
        ["404 with a PostgREST error", { status: 404, body: JSON.stringify({ code: "PGRST205", message: "no such table" }) }, "unavailable"],
        ["401 PGRST301 (refused token)", { status: 401, body: JSON.stringify({ code: "PGRST301", message: "JWT expired" }) }, "signed-out"],
        ["401 plain text", { status: 401, body: "Unauthorized" }, "unavailable"],
        ["406 PGRST116", { status: 406, body: JSON.stringify({ code: "PGRST116" }) }, "unavailable"],
        ["503", { status: 503, body: "<html>" }, "unavailable"],
        ["network failure", "network", "unavailable"],
      ];
      for (const [name, answer, expected] of cases) {
        assert.equal((await fetchDraft(backendFor(answer))).status, expected, name);
      }
    });

    test("a 404 with [] never clears an unknown save; a genuine zero-row read does", async () => {
      for (const [answer, clears] of [[{ status: 404, body: "[]" }, false], [{ status: 200, body: "[]" }, true]] as const) {
        let read: Answer = { status: 200, body: JSON.stringify([ROW]) };
        const fetcher = (async () => answers(read)()) as unknown as typeof fetch;
        const backend = supabaseDraftBackend(
          {
            auth: { getSession: async () => ({ data: { session: { access_token: "t", user: { id: A } } }, error: null }), getUser: async () => ({ data: { user: null }, error: null }) },
            rpc: () => {
              throw new Error("the answer was lost");
            },
            from: () => {
              throw new Error("unused");
            },
          },
          50,
          { check: async () => ({ kind: "authenticated", userId: A }) },
          directDraftRows(fetcher, URL_BASE, "key")
        );
        const observer = createIdentityObserver(backend, () => undefined);
        observer.reported(A);
        const who = (await observer.backend.signIn())!;
        await who.rpc("save_profile_draft", { p_draft_id: DRAFT, p_expected_revision: 1 }).catch(() => undefined);
        assert.equal(observer.writesUnsettled(A), true);
        read = answer;
        await who.draftRow(DRAFT_COLUMNS);
        assert.equal(observer.writesUnsettled(A), !clears, `${answer.status} ${answer.body}`);
      }
    });

    test("equivalent to the client library for every answer but the rewritten 404", async () => {
      const corpus: { status: number; body: string }[] = [
        { status: 200, body: "[]" },
        { status: 200, body: JSON.stringify([ROW]) },
        { status: 200, body: "[null]" },
        { status: 200, body: JSON.stringify([ROW, ROW]) },
        { status: 401, body: JSON.stringify({ code: "PGRST301", message: "JWT expired" }) },
        { status: 401, body: JSON.stringify({ code: "PGRST302", message: "x" }) },
        { status: 403, body: JSON.stringify({ code: "42501", message: "x" }) },
        { status: 406, body: JSON.stringify({ code: "PGRST116", message: "x" }) },
        { status: 503, body: JSON.stringify({ code: "PGRST000", message: "x" }) },
        { status: 404, body: "[]" },
      ];
      for (const answer of corpus) {
        const client = new PostgrestClient(`${URL_BASE}/rest/v1`, { fetch: async () => new Response(answer.body, { status: answer.status }) });
        const viaLibrary = await client.from("athlete_profile_drafts").select(DRAFT_COLUMNS).eq("owner_user_id", A).limit(2);
        const before = parseDraftRead(fromDraftList({ data: viaLibrary.data, error: viaLibrary.error, status: viaLibrary.status }), DRAFT_COLUMNS);
        const after = parseDraftRead(fromDraftHttp(answer.status, (() => {
          try {
            return { readable: true as const, value: JSON.parse(answer.body) };
          } catch {
            return { readable: false as const };
          }
        })()), DRAFT_COLUMNS);
        const kind = (read: ReturnType<typeof parseDraftRead>) => (read.kind === "token-refused" ? `token-refused ${read.proven}` : read.kind);
        if (answer.status === 404 && answer.body === "[]") {
          assert.equal(kind(before), "none", "the library: no draft (forgeable)");
          assert.equal(kind(after), "unusable", "direct: no evidence");
        } else {
          assert.equal(kind(after), kind(before), `${answer.status} ${answer.body}`);
        }
      }
    });
  });

  test("7. a backend given a real client never checks tokens with that client's auth-js", async () => {
    const calls: string[] = [];
    const client: SupabaseLike = {
      auth: {
        getSession: async () => ({ data: { session: { access_token: "token", user: { id: A } } }, error: null }),
        getUser: async () => {
          calls.push("getUser");
          return { data: { user: { id: A } }, error: null };
        },
      },
      rpc: () => {
        throw new Error("unused");
      },
      from: () => {
        throw new Error("unused");
      },
    };
    // Synthetic configuration and a mocked global fetch (B2-S1 final checkpoint): the test cannot reach a configured
    // Auth endpoint, cannot pass because configuration is missing, and swallows no error.
    const saved = {
      url: process.env.NEXT_PUBLIC_SUPABASE_URL,
      key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      fetch: globalThis.fetch,
    };
    const requests: { url: string; authorization: string | undefined; apikey: string | undefined }[] = [];
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://project.example.invalid";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "publishable-key";
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      requests.push({ url: String(url), authorization: headers.Authorization, apikey: headers.apikey });
      return new Response(JSON.stringify({ id: A }), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const who = await supabaseDraftBackend(client, 50).signIn();
      assert.equal(who?.userId, A, "the account the Auth server named");
      assert.deepEqual(calls, [], "auth-js getUser(token) can remove the browser's current session (supabase-js #2726)");
      assert.deepEqual(requests, [{ url: "https://project.example.invalid/auth/v1/user", authorization: "Bearer token", apikey: "publishable-key" }], "one direct check, with the pinned token");
    } finally {
      for (const [name, value] of [["NEXT_PUBLIC_SUPABASE_URL", saved.url], ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", saved.key]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      globalThis.fetch = saved.fetch;
    }
  });
});

/**
 * The B2-S1 final checkpoint: the two must-fix findings of the corrective re-review (Codex, 2026-12-17). Each test here
 * failed on ec590c8. They use only API that already existed, so they fail by assertion on that commit.
 */
describe("B2-S1 final checkpoint: the two must-fix findings", () => {
  /** A browser whose stored session names `stored`, checking tokens over `fetcher`. */
  const over = (fetcher: typeof fetch, stored: string = A) =>
    supabaseDraftBackend(
      {
        auth: {
          getSession: async () => ({ data: { session: { access_token: "token-of-the-session", user: { id: stored } } }, error: null }),
          getUser: async () => {
            throw new Error("the browser's Auth client must not check tokens");
          },
        },
        rpc: () => {
          throw new Error("unused");
        },
        from: () => {
          throw new Error("unused");
        },
      },
      50,
      directTokenCheck(fetcher, "https://project.example.invalid", "publishable-key")
    );
  const reply = (status: number, body: string, version: string | null = AUTH_API_VERSION) =>
    (async () => new Response(body, { status, headers: version === null ? {} : { "x-supabase-api-version": version } })) as unknown as typeof fetch;

  test("1. a success reply carrying ANY field the library reads as an error is untrusted, with an id beside it", () => {
    // msg, message, error_description and error are what auth-js's `_getErrorMessage` reads; code and error_code select the code.
    for (const field of ["msg", "message", "error_description", "error", "code", "error_code", "weak_password"]) {
      const body = { id: B, [field]: field === "weak_password" ? { reasons: [] } : "refusal" };
      assert.equal(classifyAuthUserAnswer(200, json(body), AUTH_API_VERSION).kind, "untrusted", `${field}: a user cannot be named by an error`);
      assert.equal(classifyAuthLibraryAnswer({ data: { user: body }, error: null }).kind, "untrusted", `${field} (auth-js user)`);
    }
    assert.equal(classifyAuthUserAnswer(200, json({ id: B, aud: "authenticated", email: "athlete@example.invalid" }), AUTH_API_VERSION).kind, "authenticated");
  });

  test("1b. end to end: {id: B, message} drops nothing of A's, shows nothing of B's, and hides", async () => {
    const seen: string[] = [];
    let answer = JSON.stringify({ id: A });
    const observer = createIdentityObserver(over((async () => new Response(answer, { status: 200 })) as unknown as typeof fetch), () => undefined, (account) => seen.push(account));
    observer.reported(A);
    await observer.backend.signIn();
    assert.equal(observer.who(), A);
    seen.length = 0;
    answer = JSON.stringify({ id: B, message: "refusal" });
    await assert.rejects(observer.backend.signIn());
    assert.deepEqual(seen, [], "A's kept work is not dropped on a reply that merely looks like B");
    assert.notEqual(observer.who(), B);
    assert.equal(observer.who(), null, "and A is hidden: nothing can be relied on");
  });

  test("2. an EMPTY versioned `code` is the code: no fallback to `error_code`, so it is unrecognised and untrusted", async () => {
    const body = json({ code: "", error_code: "request_timeout" });
    assert.equal(classifyAuthUserAnswer(400, body, AUTH_API_VERSION).kind, "untrusted", "auth-js selects the empty string");
    const failure = await over(reply(400, JSON.stringify({ code: "", error_code: "request_timeout" }))).signIn().then(() => null, (error: unknown) => error);
    assert.ok(failure instanceof Error);
    assert.equal(storedUserOf(failure), undefined, "no stored-session hint: the draft hides");
    // Unversioned, the same body reads `error_code`, as the library does.
    assert.equal(classifyAuthUserAnswer(400, body, null).kind, "unavailable");
  });

  test("2b. the API version is the library's own pattern: 2YYY-MM-DD only", () => {
    const both = json({ code: "bad_jwt", error_code: "request_timeout" });
    const read = (version: string | null) => classifyAuthUserAnswer(400, both, version).kind;
    // `code` is read (bad_jwt: signed out) only in a version auth-js accepts and that is at least 2024-01-01.
    for (const accepted of ["2024-01-01", "2024-06-30", "2025-12-31", "2999-12-31"]) assert.equal(read(accepted), "signed-out", accepted);
    // Otherwise `error_code` is read (request_timeout: unavailable).
    for (const rejected of ["3000-01-01", "1999-12-31", "2023-12-31", "2024-13-01", "2024-00-10", "2024-01-00", "2024-01-32", "2024-1-1", " 2024-01-01", "2024-01-01 ", "2024-01-01T00:00:00Z", "", "garbage", null]) {
      assert.equal(read(rejected), "unavailable", String(rejected));
    }
  });
});

/** The B2-S1 final checkpoint: the five should-fix items of the corrective re-review. */
describe("B2-S1 final checkpoint: the should-fix cases", () => {
  const URL_BASE = "https://project.example.invalid";
  const stall = () => new ReadableStream({ start() {} }); // headers arrive; the body never does
  const asReader = (fetcher: typeof fetch, base = URL_BASE) => directDraftRows(fetcher, base, "publishable-key");
  /** A promise that says "stalled" if `work` has not settled in `ms` (so a hang fails fast instead of timing the run out). */
  const within = <T,>(work: Promise<T>, ms = 400) =>
    Promise.race([work.then((value) => ({ settled: true as const, value }), (error: unknown) => ({ settled: true as const, error })), new Promise<{ settled: false }>((resolve) => setTimeout(() => resolve({ settled: false }), ms))]);
  const rowAnswer = (status: number, body: BodyInit | null, headers?: Record<string, string>) =>
    (async () => new Response(body, { status, headers })) as unknown as typeof fetch;

  test("a. a draft read answering 206 is unusable, whatever its body says: no code is taken from it", async () => {
    // postgrest-js treated any 2xx but 200 as unusable; so a 206 carrying PGRST301 must not become a proven refusal.
    const answer = fromDraftHttp(206, json({ code: "PGRST301", message: "x" }));
    assert.equal(answer.error?.code, undefined);
    assert.equal(parseDraftRead(answer, "draft_id").kind, "unusable");
    for (const status of [201, 203, 204, 206, 299, 302, 304]) {
      assert.equal(fromDraftHttp(status, json({ code: "PGRST301" })).error?.code, undefined, `${status}`);
      assert.equal(fromDraftHttp(status, json([])).error !== null, true, `${status} is an error, never "no draft"`);
    }
    // And through the adapter: fetchDraft says "unavailable", not "signed-out".
    const backend = supabaseDraftBackend(
      { auth: { getSession: async () => ({ data: { session: { access_token: "t", user: { id: A } } }, error: null }), getUser: async () => ({ data: { user: null }, error: null }) }, rpc: () => { throw new Error("unused"); }, from: () => { throw new Error("unused"); } },
      50,
      { check: async () => ({ kind: "authenticated", userId: A }) },
      asReader(rowAnswer(206, JSON.stringify({ code: "PGRST301", message: "x" })))
    );
    assert.equal((await fetchDraft(backend)).status, "unavailable");
    // A genuinely refused token (a 401) is still proven.
    assert.equal(parseDraftRead(fromDraftHttp(401, json({ code: "PGRST301" })), "draft_id").kind, "token-refused");
  });

  describe("b. a draft read in flight: expiry and withdrawal", () => {
    const owner = A;
    test("a 401 whose body stalls is an unproven token refusal when the read expires, not 'no answer'", async () => {
      const alive = setTimeout(() => {}, 2000); // AbortSignal.timeout does not keep the process alive by itself
      const result = await within(asReader(rowAnswer(401, stall())).read("draft_id", owner, "token", AbortSignal.timeout(40)));
      clearTimeout(alive);
      assert.equal(result.settled, true, "the read must settle by itself when its time is up");
      assert.ok("value" in result);
      assert.equal(refusesToken(result.value), true, "hidden: a 401 is a refused token whatever the body would have said");
      assert.equal(parseDraftRead(result.value, "draft_id").kind, "token-refused");
      assert.equal((parseDraftRead(result.value, "draft_id") as { proven?: boolean }).proven, false, "but nothing proves a write was not stored");
    });
    test("a 401 whose body stalls is the same when the read is WITHDRAWN meanwhile", async () => {
      const withdraw = new AbortController();
      const pending = within(asReader(rowAnswer(401, stall())).read("draft_id", owner, "token", withdraw.signal));
      setTimeout(() => withdraw.abort(), 30);
      const result = await pending;
      assert.equal(result.settled, true);
      assert.ok("value" in result && refusesToken(result.value));
    });
    test("a 401 whose body arrives in time keeps its code: PGRST301 is proven", async () => {
      const result = await within(asReader(rowAnswer(401, JSON.stringify({ code: "PGRST301", message: "JWT expired" }))).read("draft_id", owner, "token", AbortSignal.timeout(2000)));
      assert.ok(result.settled && "value" in result);
      assert.equal((parseDraftRead(result.value, "draft_id") as { proven?: boolean }).proven, true);
    });
    test("a 200 whose body stalls expires as an unreadable answer: an error, never 'no draft'", async () => {
      const alive = setTimeout(() => {}, 2000);
      const result = await within(asReader(rowAnswer(200, stall())).read("draft_id", owner, "token", AbortSignal.timeout(40)));
      clearTimeout(alive);
      assert.ok(result.settled && "value" in result);
      assert.ok(result.value.error, "an error");
      assert.equal(parseDraftRead(result.value, "draft_id").kind, "unusable");
    });
    test("expiry or withdrawal BEFORE any headers rejects (no answer), and the request is told to stop", async () => {
      for (const how of ["expiry", "withdrawal"] as const) {
        const alive = setTimeout(() => {}, 2000);
        const seen: AbortSignal[] = [];
        const never = (async (_url: string, init: RequestInit) => {
          seen.push(init.signal as AbortSignal);
          return new Promise<Response>(() => {});
        }) as unknown as typeof fetch;
        const withdraw = new AbortController();
        const signal = how === "expiry" ? AbortSignal.timeout(30) : withdraw.signal;
        const pending = within(asReader(never).read("draft_id", owner, "token", signal));
        if (how === "withdrawal") setTimeout(() => withdraw.abort(), 20);
        const result = await pending;
        clearTimeout(alive);
        assert.ok(result.settled && "error" in result, `${how}: rejected`);
        assert.equal(seen[0]?.aborted, true, `${how}: the request itself was stopped`);
      }
    });
    test("an already withdrawn read sends nothing", async () => {
      let sent = 0;
      const counting = (async () => {
        sent += 1;
        return new Response("[]", { status: 200 });
      }) as unknown as typeof fetch;
      const gone = new AbortController();
      gone.abort();
      const result = await within(asReader(counting).read("draft_id", owner, "token", gone.signal));
      assert.ok(result.settled && "error" in result);
      assert.equal(sent, 0);
    });
    test("through the observer: a stalled 401 on a draft read hides the draft and drops nothing", async () => {
      const alive = setTimeout(() => {}, 3000);
      const seen: string[] = [];
      const backend = supabaseDraftBackend(
        { auth: { getSession: async () => ({ data: { session: { access_token: "t", user: { id: A } } }, error: null }), getUser: async () => ({ data: { user: null }, error: null }) }, rpc: () => { throw new Error("unused"); }, from: () => { throw new Error("unused"); } },
        40,
        { check: async () => ({ kind: "authenticated", userId: A }) },
        asReader(rowAnswer(401, stall()))
      );
      const observer = createIdentityObserver(backend, () => undefined, (account) => seen.push(account));
      observer.reported(A);
      const who = (await observer.backend.signIn())!;
      assert.equal(observer.who(), A);
      seen.length = 0;
      await who.draftRow("draft_id, revision").catch(() => undefined);
      clearTimeout(alive);
      assert.equal(observer.who(), null, "hidden");
      assert.deepEqual(seen, []);
    });
  });

  test("c. a project URL with trailing slashes gives the same request paths as one without", async () => {
    const paths: string[] = [];
    const record = (async (url: string) => {
      paths.push(new URL(url).pathname);
      return new Response(url.includes("/auth/v1/user") ? JSON.stringify({ id: A }) : "[]", { status: 200 });
    }) as unknown as typeof fetch;
    for (const base of [URL_BASE, `${URL_BASE}/`, `${URL_BASE}//`]) {
      await asReader(record, base).read("draft_id", A, "token", AbortSignal.timeout(2000));
      await directTokenCheck(record, base, "publishable-key").check("token");
    }
    assert.deepEqual(paths, Array(3).fill(["/rest/v1/athlete_profile_drafts", "/auth/v1/user"]).flat());
  });

  test("d. delayed bodies: one arriving after the deadline is classified exactly as one arriving in time", async () => {
    const late = (text: string, status: number, version: string | null = AUTH_API_VERSION) => () =>
      new Response(
        new ReadableStream({
          start(controller) {
            setTimeout(() => {
              controller.enqueue(new TextEncoder().encode(text));
              controller.close();
            }, 40);
          },
        }),
        { status, headers: version === null ? {} : { "x-supabase-api-version": version } }
      );
    const cases: [string, () => Response, string | null, boolean][] = [
      // [name, the delayed answer, who is in force once it lands, whether anything may be dropped]
      ["a verified B", late(JSON.stringify({ id: B }), 200), B, true],
      ["{id: B, message}", late(JSON.stringify({ id: B, message: "refusal" }), 200), null, false],
      ["an unreadable 200", late("<html>", 200), null, false],
      ["400 bad_jwt", late(JSON.stringify({ code: "bad_jwt" }), 400), null, false],
      ["400 empty code beside request_timeout", late(JSON.stringify({ code: "", error_code: "request_timeout" }), 400), null, false],
      ["a generic 404", late(JSON.stringify({ message: "Not Found" }), 404), null, false],
    ];
    for (const [name, delayed, who, mayDrop] of cases) {
      let first = true;
      const fetcher = (async () => {
        if (first) {
          first = false;
          return new Response(JSON.stringify({ id: A }), { status: 200 });
        }
        return delayed();
      }) as unknown as typeof fetch;
      const seen: string[] = [];
      const backend = supabaseDraftBackend(
        { auth: { getSession: async () => ({ data: { session: { access_token: "t", user: { id: A } } }, error: null }), getUser: async () => ({ data: { user: null }, error: null }) }, rpc: () => { throw new Error("unused"); }, from: () => { throw new Error("unused"); } },
        10,
        directTokenCheck(fetcher, URL_BASE, "publishable-key")
      );
      const observer = createIdentityObserver(backend, () => undefined, (account) => seen.push(account));
      observer.reported(A);
      await observer.backend.signIn();
      seen.length = 0;
      await assert.rejects(observer.backend.signIn(), name);
      await new Promise((resolve) => setTimeout(resolve, 120));
      assert.equal(observer.who(), who, `${name}: who is in force once it lands`);
      if (!mayDrop) assert.deepEqual(seen, [], `${name}: nothing dropped`);
    }
  });

  describe("e. ambiguous or failed Auth answers never restore, discard or expose an account", () => {
    const V = { "x-supabase-api-version": AUTH_API_VERSION };
    const AMBIGUOUS: [string, () => Response | "network"][] = [
      ["network failure or CORS", () => "network"],
      ["503 html", () => new Response("<html>", { status: 503 })],
      ["429 rate limit", () => new Response(JSON.stringify({ code: "over_request_rate_limit" }), { status: 429, headers: V })],
      ["408", () => new Response("", { status: 408 })],
      ["200 html", () => new Response("<html>", { status: 200, headers: V })],
      ["200 empty", () => new Response("", { status: 200, headers: V })],
      ["200 null", () => new Response("null", { status: 200, headers: V })],
      ["200 {}", () => new Response("{}", { status: 200, headers: V })],
      ["200 {id: B, message}", () => new Response(JSON.stringify({ id: B, message: "refusal" }), { status: 200, headers: V })],
      ["200 {id: B, code}", () => new Response(JSON.stringify({ id: B, code: "bad_jwt" }), { status: 200, headers: V })],
      ["200 {user: {id: B}}", () => new Response(JSON.stringify({ user: { id: B } }), { status: 200, headers: V })],
      ["200 {id: not a uuid}", () => new Response(JSON.stringify({ id: "x" }), { status: 200, headers: V })],
      ["201 {id: B}", () => new Response(JSON.stringify({ id: B }), { status: 201, headers: V })],
      // A top-level id for B beside a nested user for A: auth-js would take the nested one (final corrective pass, finding 1).
      ["200 {id: B, user: {id: A}}", () => new Response(JSON.stringify({ id: B, user: { id: A } }), { status: 200, headers: V })],
      ["200 {id: A, user: {id: B}}", () => new Response(JSON.stringify({ id: A, user: { id: B } }), { status: 200, headers: V })],
      ["404 generic", () => new Response(JSON.stringify({ message: "Not Found" }), { status: 404, headers: V })],
      ["400 validation_failed", () => new Response(JSON.stringify({ code: "validation_failed" }), { status: 400, headers: V })],
      ["400 empty code, transient error_code", () => new Response(JSON.stringify({ code: "", error_code: "request_timeout" }), { status: 400, headers: V })],
      ["unversioned 400 string code", () => new Response(JSON.stringify({ code: "bad_jwt" }), { status: 400 })],
    ];
    const observe = (fetcher: typeof fetch, stored: string, seen: string[]) =>
      createIdentityObserver(
        supabaseDraftBackend(
          { auth: { getSession: async () => ({ data: { session: { access_token: "t", user: { id: stored } } }, error: null }), getUser: async () => ({ data: { user: null }, error: null }) }, rpc: () => { throw new Error("unused"); }, from: () => { throw new Error("unused"); } },
          50,
          directTokenCheck(fetcher, URL_BASE, "publishable-key")
        ),
        () => undefined,
        (account) => seen.push(account)
      );
    /** The first check answers A; every later one answers `ambiguous`. */
    const phased = (ambiguous: () => Response | "network") => {
      let calls = 0;
      return (async () => {
        calls += 1;
        if (calls === 1) return new Response(JSON.stringify({ id: A }), { status: 200, headers: V });
        const answer = ambiguous();
        if (answer === "network") throw new TypeError("Failed to fetch");
        return answer;
      }) as unknown as typeof fetch;
    };
    for (const [name, ambiguous] of AMBIGUOUS) {
      test(`${name}: A settled, an ambiguous check: A's work is not dropped, B is never in force`, async () => {
        const seen: string[] = [];
        const observer = observe(phased(ambiguous), A, seen);
        observer.reported(A);
        await observer.backend.signIn();
        seen.length = 0;
        await observer.backend.signIn().catch(() => undefined);
        assert.deepEqual(seen, [], "nothing dropped");
        assert.notEqual(observer.who(), B);
        assert.ok(observer.who() === A || observer.who() === null, `A or nobody, not ${String(observer.who())}`);
      });
      test(`${name}: A's work kept after a sign-out, an unverified report of A: A is not restored, nothing dropped`, async () => {
        const seen: string[] = [];
        const observer = observe(phased(ambiguous), A, seen);
        observer.reported(A);
        await observer.backend.signIn(); // A verified
        observer.reported(null); // the session ended: A's work is kept
        seen.length = 0;
        observer.reported(A); // the stored session names A again; a settling check runs and gets the ambiguous answer
        await new Promise((resolve) => setTimeout(resolve, 60));
        assert.notEqual(observer.who(), A, "not restored on an answer that proves nothing");
        assert.notEqual(observer.who(), B);
        assert.deepEqual(seen, [], "nothing dropped");
      });
      test(`${name}: the browser's stored session names B while the check is ambiguous: A is hidden, nothing dropped, B is not trusted`, async () => {
        const seen: string[] = [];
        const first = (async () => {
          const answer = ambiguous();
          if (answer === "network") throw new TypeError("Failed to fetch");
          return answer;
        }) as unknown as typeof fetch;
        const observer = observe(first, B, seen);
        observer.reported(A);
        seen.length = 0; // A's own first report is a sighting of A: what matters is what the ambiguous check adds
        await observer.backend.signIn().catch(() => undefined);
        assert.deepEqual(seen, [], "an unverified stored session never drops work");
        assert.notEqual(observer.who(), A, "A is not shown on an answer that proves nothing");
      });
    }
  });
});

/**
 * B2-S1 final corrective pass: the two must-fix findings of the final focused review (Codex, 2026-12-17) and the stalled-5xx
 * note. The tests of findings 1 and 2 failed on 968fb3b (they use only API that existed, so they fail by assertion).
 */
describe("B2-S1 final corrective pass", () => {
  const V = { "x-supabase-api-version": AUTH_API_VERSION };
  const stall = () => new ReadableStream({ start() {} });
  const settlesWithin = <T,>(work: Promise<T>, ms = 400) =>
    Promise.race([work.then((value) => ({ settled: true as const, value }), (error: unknown) => ({ settled: true as const, error })), new Promise<{ settled: false }>((resolve) => setTimeout(() => resolve({ settled: false }), ms))]);
  /** A throwaway HTTP server on 127.0.0.1 (nothing leaves the machine) that records every path it is asked for. */
  async function localServer(answer: (path: string) => { status: number; headers?: Record<string, string | undefined>; body?: string }) {
    const hits: string[] = [];
    const server = createServer((request, response) => {
      const path = request.url ?? "";
      hits.push(path);
      const { status, headers, body } = answer(path);
      response.writeHead(status, headers);
      response.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    return {
      base: `http://127.0.0.1:${port}`,
      hits,
      close: () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    };
  }
  const REDIRECTS = [301, 302, 303, 307, 308];

  describe("1. a nested user beside a top-level id", () => {
    test("a success body with a non-null `user` is untrusted whatever ids it holds, in either direction", () => {
      for (const body of [
        { id: B, user: { id: A } },
        { id: A, user: { id: B } },
        { id: B, user: { id: A }, aud: "authenticated" },
        { user: { id: A } },
        { id: B, user: {} },
        { id: B, user: "x" },
        { id: B, user: 0 },
        { id: B, user: false },
      ]) {
        assert.equal(classifyAuthUserAnswer(200, json(body), AUTH_API_VERSION).kind, "untrusted", JSON.stringify(body));
      }
      // auth-js takes `data.user ?? data`: a null (or absent) `user` leaves the flat body as the user, and so do we.
      for (const body of [{ id: B, user: null }, { id: B }]) {
        const check = classifyAuthUserAnswer(200, json(body), AUTH_API_VERSION);
        assert.equal(check.kind === "authenticated" && check.userId, B, JSON.stringify(body));
      }
    });

    test("end to end: {id: B, user: {id: A}} drops nothing of A's, puts B in force nowhere, and hides A", async () => {
      for (const body of [{ id: B, user: { id: A } }, { id: A, user: { id: B } }]) {
        let answer: object = { id: A };
        const seen: string[] = [];
        const observer = createIdentityObserver(
          supabaseDraftBackend(
            { auth: { getSession: async () => ({ data: { session: { access_token: "t", user: { id: A } } }, error: null }), getUser: async () => ({ data: { user: null }, error: null }) }, rpc: () => { throw new Error("unused"); }, from: () => { throw new Error("unused"); } },
            50,
            directTokenCheck((async () => new Response(JSON.stringify(answer), { status: 200, headers: V })) as unknown as typeof fetch, "https://project.example.invalid", "publishable-key")
          ),
          () => undefined,
          (account) => seen.push(account)
        );
        observer.reported(A);
        await observer.backend.signIn();
        assert.equal(observer.who(), A);
        seen.length = 0;
        answer = body;
        await assert.rejects(observer.backend.signIn(), JSON.stringify(body));
        assert.deepEqual(seen, [], `${JSON.stringify(body)}: A's kept work is not dropped`);
        assert.notEqual(observer.who(), B);
        assert.equal(observer.who(), null, "A is hidden: the answer cannot be relied on");
      }
    });
  });

  describe("2. redirects, with the real fetch against a real local HTTP server", () => {
    const owner = A;
    const rowsOver = (base: string) => directDraftRows(undefined, base, "publishable-key");
    const redirecting = (status: number) =>
      localServer((path) =>
        path.startsWith("/rest/v1/athlete_profile_drafts")
          ? { status, headers: { location: "/elsewhere" } }
          : path === "/elsewhere"
            ? { status: 200, headers: { "content-type": "application/json" }, body: "[]" }
            : { status: 404 }
      );

    test("the draft read does not follow a redirect: it is 'no answer', and the destination is never asked", async () => {
      for (const status of REDIRECTS) {
        const server = await redirecting(status);
        try {
          const result = await settlesWithin(rowsOver(server.base).read("draft_id, revision", owner, "token", AbortSignal.timeout(3000)), 3000);
          assert.ok(result.settled && "error" in result, `${status}: the read is refused, not answered`);
          // The redirect really was received and refused: not a request that failed before it left (S1 recheck note B).
          assert.equal(server.hits.filter((path) => path.startsWith("/rest/v1/athlete_profile_drafts?")).length, 1, `${status}: the redirecting endpoint was requested`);
          assert.deepEqual(server.hits.filter((path) => path === "/elsewhere"), [], `${status}: the destination was never requested`);
        } finally {
          await server.close();
        }
      }
    });

    test("a redirect to an empty list neither reads as 'no draft' nor settles an uncertain save", async () => {
      const server = await redirecting(302);
      try {
        const rows = rowsOver(server.base);
        const inner: DraftBackend = {
          signIn: async () => ({
            userId: owner,
            rpc: async () => {
              throw new Error("the answer was lost");
            },
            draftRow: (columns, signal) => rows.read(columns, owner, "token", signal ?? AbortSignal.timeout(3000)),
          }),
        };
        assert.equal((await fetchDraft(inner)).status, "unavailable", "never 'none'");
        const observer = createIdentityObserver(inner, () => undefined);
        observer.reported(A);
        const who = (await observer.backend.signIn())!;
        await who.rpc("save_profile_draft", { p_draft_id: DRAFT, p_expected_revision: 1 }).catch(() => undefined);
        assert.equal(observer.writesUnsettled(A), true);
        await who.draftRow("draft_id, revision").catch(() => undefined);
        assert.equal(observer.writesUnsettled(A), true, "the save is still unconfirmed");
        assert.ok(server.hits.some((path) => path.startsWith("/rest/v1/athlete_profile_drafts?")), "the redirecting endpoint was requested");
        assert.deepEqual(server.hits.filter((path) => path === "/elsewhere"), [], "the destination was never requested");
      } finally {
        await server.close();
      }
    });

    test("control: the same server answering 200 [] directly IS a genuine zero-row read, and it does settle the save", async () => {
      const server = await localServer(() => ({ status: 200, headers: { "content-type": "application/json" }, body: "[]" }));
      try {
        const rows = rowsOver(server.base);
        const inner: DraftBackend = {
          signIn: async () => ({
            userId: owner,
            rpc: async () => {
              throw new Error("the answer was lost");
            },
            draftRow: (columns, signal) => rows.read(columns, owner, "token", signal ?? AbortSignal.timeout(3000)),
          }),
        };
        assert.equal((await fetchDraft(inner)).status, "none");
        const observer = createIdentityObserver(inner, () => undefined);
        observer.reported(A);
        const who = (await observer.backend.signIn())!;
        await who.rpc("save_profile_draft", { p_draft_id: DRAFT, p_expected_revision: 1 }).catch(() => undefined);
        assert.equal(observer.writesUnsettled(A), true);
        await who.draftRow("draft_id, revision");
        assert.equal(observer.writesUnsettled(A), false);
      } finally {
        await server.close();
      }
    });

    test("the Auth check does not follow a redirect either: a destination naming B never authenticates B", async () => {
      for (const status of REDIRECTS) {
        const server = await localServer((path) =>
          path === "/auth/v1/user"
            ? { status, headers: { location: "/elsewhere" } }
            : path === "/elsewhere"
              ? { status: 200, headers: { ...V, "content-type": "application/json" }, body: JSON.stringify({ id: B }) }
              : { status: 404 }
        );
        try {
          const check = await directTokenCheck(undefined, server.base, "publishable-key").check("token");
          assert.equal(check.kind, "unavailable", `${status}: no answer, never an account`);
          assert.deepEqual(server.hits.filter((path) => path === "/auth/v1/user"), ["/auth/v1/user"], `${status}: the redirecting endpoint was requested once`);
          assert.deepEqual(server.hits.filter((path) => path === "/elsewhere"), [], `${status}: the destination was never requested`);
        } finally {
          await server.close();
        }
      }
    });

    test("both requests say so: redirect is 'error'", async () => {
      const seen: { what: string; redirect: RequestRedirect | undefined }[] = [];
      const record = (what: string) =>
        (async (_url: string, init: RequestInit) => {
          seen.push({ what, redirect: init.redirect });
          return new Response(what === "auth" ? JSON.stringify({ id: A }) : "[]", { status: 200, headers: V });
        }) as unknown as typeof fetch;
      await directTokenCheck(record("auth"), "https://project.example.invalid", "k").check("token");
      await directDraftRows(record("draft"), "https://project.example.invalid", "k").read("draft_id", A, "token", AbortSignal.timeout(2000));
      assert.deepEqual(seen, [{ what: "auth", redirect: "error" }, { what: "draft", redirect: "error" }]);
    });
  });

  describe("note: a stalled 5xx body is decided from its status too", () => {
    test("/user answering 500, 502, 503 or 505 with a body that never arrives is 'unavailable' at once", async () => {
      for (const status of [500, 502, 503, 505]) {
        const fetcher = (async () => new Response(stall(), { status })) as unknown as typeof fetch;
        const result = await settlesWithin(directTokenCheck(fetcher, "https://project.example.invalid", "k").check("token"));
        assert.ok(result.settled && "value" in result, `${status}: decided without the body`);
        assert.equal(result.value.kind, "unavailable", String(status));
      }
    });
  });
});

describe("B2 integrated gate, finding 1: a save is confirmed only by the database's own direct, trustworthy answer", () => {
  const KEY = "publishable-key";
  const TOKEN = "token-of-A";
  type Seen = { method: string; path: string; headers: Record<string, string | string[] | undefined>; body: string };
  type Reply = { status: number; headers?: Record<string, string>; body?: string; hang?: "all" | "body"; reset?: boolean; after?: number };
  /** A real HTTP server on 127.0.0.1: every request it receives is recorded, and `answer` decides the reply. */
  async function server(answer: (path: string) => Reply) {
    const seen: Seen[] = [];
    const http = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const path = request.url ?? "";
        seen.push({ method: request.method ?? "", path, headers: request.headers, body });
        const reply = answer(path);
        if (reply.reset) return void request.socket.destroy();
        if (reply.hang === "all") return;
        const send = () => {
          response.writeHead(reply.status, { "content-type": "application/json", ...reply.headers });
          if (reply.hang === "body") return void response.write("");
          response.end(reply.body ?? "");
        };
        if (reply.after) setTimeout(send, reply.after);
        else send();
      });
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const { port } = http.address() as { port: number };
    return {
      base: `http://127.0.0.1:${port}`,
      seen,
      close: () =>
        new Promise<void>((resolve) => {
          http.closeAllConnections();
          http.close(() => resolve());
        }),
    };
  }
  /**
   * The real adapter, as the app makes it, over the local server: the project URL and key come from the environment (so the
   * adapter's own default transport is what is tested), the token is A's. The client's `rpc` is a REAL supabase-js client
   * at the same server (the app's client, schema `public`): before this gate the adapter sent RPCs through it.
   */
  const supabaseAt = (base: string) => createSupabaseClient(base, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  /** The browser's stored session's token, as `getSession` reports it now (a test may sign in as someone else). */
  let sessionToken = TOKEN;
  async function adapterAt<T>(base: string, run: (backend: DraftBackend) => Promise<T>, limitMs = 2000): Promise<T> {
    const before = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY };
    process.env.NEXT_PUBLIC_SUPABASE_URL = base;
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = KEY;
    try {
      const library = supabaseAt(base);
      const client = {
        auth: {
          getSession: async () => ({ data: { session: { access_token: sessionToken, user: { id: A } } }, error: null }),
          getUser: async () => {
            throw new Error("tokens are checked by the stand-in below");
          },
        },
        rpc: (name: string, args?: Record<string, unknown>) => library.rpc(name, args),
        from: () => {
          throw new Error("no reads in these tests");
        },
      } as unknown as SupabaseLike;
      return await run(supabaseDraftBackend(client, limitMs, { check: async () => ({ kind: "authenticated", userId: A }) }));
    } finally {
      if (before.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      else process.env.NEXT_PUBLIC_SUPABASE_URL = before.url;
      if (before.key === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
      else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = before.key;
    }
  }
  const SAVE = { p_draft_id: DRAFT, p_expected_revision: 1, p_changes: { bio: "mine" } };
  const ACK = JSON.stringify({ draft_id: DRAFT, revision: 2 });
  const CREATED = JSON.stringify({ draft_id: DRAFT, revision: 1, created: true });
  const saveVia = async (reply: (path: string) => Reply, limitMs?: number) => {
    const s = await server(reply);
    try {
      const answer = await adapterAt(
        s.base,
        async (backend) => (await backend.signIn())!.rpc("save_profile_draft", SAVE).catch((failure: unknown) => ({ failure })),
        limitMs
      );
      return { answer, seen: s.seen };
    } finally {
      await s.close();
    }
  };
  const verdict = (answer: unknown) =>
    "failure" in (answer as object) ? "no answer (rejected)" : parseSaveAnswer({ draftId: DRAFT, expectedRevision: 1 }, answer as DataAnswer).kind;
  const REDIRECTS = [301, 302, 303, 307, 308];

  test("a redirected save is never confirmed, and the redirect's destination is never asked", async () => {
    for (const status of REDIRECTS) {
      const { answer, seen } = await saveVia((path) =>
        path.startsWith("/rest/v1/rpc/") ? { status, headers: { location: "/elsewhere" } } : { status: 200, body: ACK }
      );
      assert.notEqual(verdict(answer), "saved", `${status}: confirmed by whatever answered the redirect`);
      assert.deepEqual(seen.map((s) => `${s.method} ${s.path}`), ["POST /rest/v1/rpc/save_profile_draft"], `${status}: the endpoint once, the destination never`);
    }
  });

  test("a redirected create is never confirmed either", async () => {
    for (const status of REDIRECTS) {
      const s = await server((path) => (path.startsWith("/rest/v1/rpc/") ? { status, headers: { location: "/elsewhere" } } : { status: 200, body: CREATED }));
      try {
        const answer = await adapterAt(s.base, async (backend) => (await backend.signIn())!.rpc("create_profile_draft", { p_fields: {} }));
        assert.equal(parseCreateAnswer(answer).kind, "unknown", `${status}`);
        assert.deepEqual(s.seen.map((x) => x.path), ["/rest/v1/rpc/create_profile_draft"], `${status}`);
      } finally {
        await s.close();
      }
    }
  });

  test("the tab's tracker keeps a redirected save unsettled, so it is read back and never called saved", async () => {
    const s = await server((path) => (path.startsWith("/rest/v1/rpc/") ? { status: 307, headers: { location: "/elsewhere" } } : { status: 200, body: ACK }));
    try {
      await adapterAt(s.base, async (backend) => {
        const observer = createIdentityObserver(backend, () => undefined);
        observer.reported(A);
        const who = (await observer.backend.signIn())!;
        await who.rpc("save_profile_draft", SAVE).catch(() => undefined);
        assert.equal(observer.writesUnsettled(A), true, "the save is still unconfirmed");
      });
    } finally {
      await s.close();
    }
  });

  test("the direct request is the request the library made: method, path, body, key, token, schema", async () => {
    const s = await server(() => ({ status: 200, body: ACK }));
    try {
      await adapterAt(s.base, async (backend) => void (await (await backend.signIn())!.rpc("save_profile_draft", SAVE)));
      await supabaseAt(s.base).rpc("save_profile_draft", SAVE).setHeader("Authorization", `Bearer ${TOKEN}`);
      const [ours, library] = s.seen;
      const shape = (x: Seen) => ({
        method: x.method,
        path: x.path,
        body: JSON.parse(x.body),
        apikey: x.headers.apikey,
        authorization: x.headers.authorization,
        contentType: x.headers["content-type"],
        contentProfile: x.headers["content-profile"],
        cookie: x.headers.cookie,
      });
      assert.deepEqual(shape(ours), shape(library));
      assert.equal(ours.headers.authorization, `Bearer ${TOKEN}`);
      assert.equal(ours.headers["content-profile"], "public");
    } finally {
      await s.close();
    }
  });

  test("a 200 whose body is not exactly this save's acknowledgement is never confirmed", async () => {
    for (const body of ["", "not json", "null", "[]", "{}", JSON.stringify({ draft_id: B, revision: 2 }), JSON.stringify({ draft_id: DRAFT, revision: 1 }),
      JSON.stringify({ draft_id: DRAFT, revision: 3 }), JSON.stringify({ draft_id: DRAFT, revision: "2" }), JSON.stringify({ draft_id: DRAFT }), JSON.stringify({ code: "PT409" })]) {
      const { answer } = await saveVia(() => ({ status: 200, body }));
      assert.equal(verdict(answer), "unknown", body);
    }
  });

  test("only a 200 confirms: any other success status with a perfect acknowledgement is not proof", async () => {
    for (const status of [201, 202, 203, 206]) {
      const { answer } = await saveVia(() => ({ status, body: ACK }));
      assert.equal(verdict(answer), "unknown", String(status));
    }
    assert.equal(verdict((await saveVia(() => ({ status: 200, body: ACK }))).answer), "saved", "and a 200 still does");
  });

  test("HTTP errors: a definite refusal needs its code AND a client-error status; everything else is unknown", async () => {
    // Every coded body has the `message` PostgREST always sends (C1: a body without one is not PostgREST's, see the C1 tests).
    const cases: [number, unknown, string][] = [
      [409, { code: "PT409", message: "the draft has changed" }, "refused"],
      [401, { code: "PGRST301", message: "JWT expired" }, "refused"],
      [400, { code: "23514", message: "invalid draft field", details: "bio:too_long" }, "refused"],
      [403, { code: "42501", message: "not eligible" }, "refused"],
      [401, { message: "no code" }, "unknown"],
      [500, { code: "PT409", message: "the draft has changed" }, "unknown"],
      [503, { code: "42501", message: "not eligible" }, "unknown"],
      [502, "<html>bad gateway</html>", "unknown"],
      [404, [], "unknown"],
    ];
    for (const [status, body, expected] of cases) {
      const { answer } = await saveVia(() => ({ status, body: typeof body === "string" ? body : JSON.stringify(body) }));
      assert.equal(verdict(answer), expected, `${status} ${JSON.stringify(body)}`);
    }
  });

  test("no answer in time, a connection cut, a body that never comes, an answer after the deadline: unknown, and sent ONCE", async () => {
    const replies: [string, Reply][] = [
      ["no answer at all", { status: 200, hang: "all" }],
      ["the connection cut after the request arrived", { status: 200, reset: true }],
      ["the status, then a body that never comes", { status: 200, hang: "body" }],
      ["the acknowledgement, after the deadline", { status: 200, body: ACK, after: 400 }],
    ];
    for (const [name, reply] of replies) {
      const { answer, seen } = await saveVia(() => reply, 150);
      assert.notEqual(verdict(answer), "saved", name);
      assert.notEqual(verdict(answer), "refused", name);
      assert.equal(seen.length, 1, `${name}: never resent`);
    }
  });

  test("the direct call keeps the adapter's guarantees: withdrawn before it leaves, nothing is sent; withdrawn in flight, it stops", async () => {
    for (const withoutAny of [false, true]) {
      const original = AbortSignal.any;
      if (withoutAny) (AbortSignal as { any?: unknown }).any = undefined;
      const s = await server(() => ({ status: 200, hang: "all" }));
      try {
        await adapterAt(s.base, async (backend) => {
          const who = (await backend.signIn())!;
          const gone = new AbortController();
          gone.abort();
          const unsent = await who.rpc("save_profile_draft", SAVE, gone.signal);
          assert.equal(verdict(unsent), "unknown", `${withoutAny}: already withdrawn`);
          assert.equal(s.seen.length, 0, `${withoutAny}: an already withdrawn call sends nothing`);
          const withdraw = new AbortController();
          const started = Date.now();
          const inFlight = who.rpc("save_profile_draft", SAVE, withdraw.signal);
          await new Promise((resolve) => setTimeout(resolve, 50));
          withdraw.abort();
          assert.equal(verdict(await inFlight), "unknown", `${withoutAny}: withdrawn in flight`);
          assert.ok(Date.now() - started < 1500, `${withoutAny}: it stopped on the withdrawal, not on the time limit`);
          assert.equal(s.seen.length, 1, `${withoutAny}: sent once, never resent`);
        });
      } finally {
        (AbortSignal as { any?: unknown }).any = original;
        await s.close();
      }
    }
  });

  test("every direct call carries the token that was CHECKED, even after the browser signed in as someone else", async () => {
    const s = await server(() => ({ status: 200, body: ACK }));
    try {
      await adapterAt(s.base, async (backend) => {
        const who = (await backend.signIn())!;
        sessionToken = "token-of-B";
        await who.rpc("save_profile_draft", SAVE);
        await who.rpc("participation_status", undefined);
      });
      assert.deepEqual(s.seen.map((x) => x.headers.authorization), [`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
      assert.equal(s.seen[1].body, "{}", "no arguments: an empty object, as postgrest-js sends");
    } finally {
      sessionToken = TOKEN;
      await s.close();
    }
  });

  test("the Data API contract over real HTTP: a refusal needs its own status; a contradictory 200 confirms nothing", async () => {
    const cases: [number, unknown, string][] = [
      [409, { code: "PT409", message: "the draft has changed" }, "refused"],
      [400, { code: "PT409", message: "the draft has changed" }, "unknown"],
      [403, { code: "42501", message: "not eligible" }, "refused"],
      [401, { code: "42501", message: "not eligible" }, "unknown"],
      [400, { code: "23514", message: "invalid draft field", details: "bio:too_long" }, "refused"],
      [409, { code: "23514", message: "invalid draft field" }, "unknown"],
      [409, { code: "23505", message: "taken" }, "unknown"],
      [409, { code: "PT409", message: "m", draft_id: DRAFT }, "unknown"],
      [200, { draft_id: DRAFT, revision: 2, code: "PT409" }, "unknown"],
      [200, { draft_id: DRAFT, revision: 2, created: true }, "unknown"],
    ];
    for (const [status, body, expected] of cases) {
      const { answer } = await saveVia(() => ({ status, body: JSON.stringify(body) }));
      assert.equal(verdict(answer), expected, `${status} ${JSON.stringify(body)}`);
    }
  });

  // C1 (combined review): PostgREST's error body ALWAYS has a string `message` (`raise exception '...'` carries one), and the
  // contract table requires it. A body without one is not PostgREST's, so its code, even at the documented status, proves nothing.
  test("C1: an error body without a string `message` proves nothing: a message-less PT409 at 409 cannot settle an uncertain save", async () => {
    for (const body of ['{"code":"PT409"}', '{"code":"PT409","message":null}', '{"code":"PT409","message":7}', '{"code":"PT409","message":["m"]}', '{"code":"PT409","details":"d","hint":null}']) {
      const { answer, seen } = await saveVia(() => ({ status: 409, body }));
      assert.equal(verdict(answer), "unknown", body);
      assert.equal(seen.length, 1, `${body}: sent once`);
    }
    assert.equal(verdict((await saveVia(() => ({ status: 409, body: '{"code":"PT409","message":"the draft has changed"}' }))).answer), "refused", "with its message it IS the refusal");
    // Through the draft session: the save stays uncertain (edits pending, nothing sendable over it) instead of going stale.
    const s = await server(() => ({ status: 409, body: '{"code":"PT409"}' }));
    try {
      const outcome = await adapterAt(s.base, async (backend) => {
        const session = openDraftSession(backend, A, { draftId: DRAFT, revision: 1, fields: newDraftFields({}) });
        const first = await session.save({ bio: "mine" });
        return { first: first.status, state: session.state(), second: (await session.save({})).status, sent: s.seen.length };
      });
      assert.deepEqual(outcome, { first: "uncertain", state: "uncertain", second: "uncertain", sent: 1 });
    } finally {
      await s.close();
    }
  });

  test("C1: every documented refusal without its message is unknown, from the RPC reader and the draft read alike", () => {
    for (const [code, status] of [["PT409", 409], ["42501", 403], ["23514", 400], ["23505", 409], ["PGRST301", 401], ["PGRST303", 401], ["PGRST202", 404]] as const) {
      const bare = JSON.stringify({ code });
      const withMessage = JSON.stringify({ code, message: "m" });
      for (const [name, read] of [
        ["rpc", (text: string) => fromRpcHttp(status, text)],
        ["draft read", (text: string) => fromDraftHttp(status, { readable: true, value: JSON.parse(text) })],
      ] as const) {
        assert.equal(classifyDataError(read(bare))?.kind, status === 401 ? "token-refused" : "unknown", `${name} ${code} without a message`);
        if (status === 401) assert.deepEqual(classifyDataError(read(bare)), { kind: "token-refused", proven: false }, `${name} ${code}: hides, proves nothing`);
        assert.notEqual(classifyDataError(read(withMessage))?.kind, "unknown", `${name} ${code} with its message is the database's answer`);
      }
    }
  });

  test("the participation lookup over real HTTP: a token-refusal code signs out only at 401", async () => {
    const cases: [number, unknown, string | null][] = [
      [200, "adult_approved", "adult_approved"],
      [401, { code: "PGRST301", message: "JWT expired" }, "signed-out"],
      [500, { code: "PGRST301", message: "JWT expired" }, null],
      [503, { code: "PGRST303", message: "m" }, null],
      [403, { code: "PGRST301", message: "m" }, null],
      [200, { status: "adult_approved" }, null],
    ];
    for (const [status, body, expected] of cases) {
      const s = await server(() => ({ status, body: JSON.stringify(body) }));
      try {
        // `lookUpDraftParticipation` tells "signed out" apart (`getDraftParticipation` folds it into null).
        const got = await adapterAt(s.base, (backend) => lookUpDraftParticipation(backend));
        assert.equal(got, expected, `${status} ${JSON.stringify(body)}`);
      } finally {
        await s.close();
      }
    }
  });

  test("only database function names reach the path", async () => {
    const s = await server(() => ({ status: 200, body: ACK }));
    try {
      await adapterAt(s.base, async (backend) => {
        const who = (await backend.signIn())!;
        for (const name of ["../athlete_profile_drafts", "save_profile_draft?x=1", "Save", ""]) {
          await assert.rejects(who.rpc(name, {}), /not a database function/, name);
        }
      });
      assert.equal(s.seen.length, 0);
    } finally {
      await s.close();
    }
  });

  test("the answer, classified without the transport: saved only at status 200, refused only at 4xx", () => {
    const ack = { draft_id: DRAFT, revision: 2 };
    const sent = { draftId: DRAFT, expectedRevision: 1 };
    assert.equal(parseSaveAnswer(sent, { data: ack, error: null, status: 200 }).kind, "saved");
    for (const status of [undefined, 0, 201, 204, 206, 304, 400, 500]) {
      assert.equal(parseSaveAnswer(sent, { data: ack, error: null, status }).kind, "unknown", `ack at ${status}`);
    }
    // CHANGED EXPECTATION (Data API contract closure, G1): this test first said a `PT409` was a refusal at ANY 4xx. The database
    // answers it only with 409 (`raise ... errcode 'PT409'`, mapped by PostgREST to that status), so any other status is not
    // the database's refusal and proves nothing.
    assert.equal(parseSaveAnswer(sent, { data: null, error: { code: "PT409" }, status: 409 }).kind, "refused", "PT409 at 409");
    for (const status of [undefined, 0, 200, 302, 400, 401, 403, 404, 422, 499, 500, 503]) {
      assert.equal(parseSaveAnswer(sent, { data: null, error: { code: "PT409" }, status }).kind, "unknown", `PT409 at ${status}`);
    }
    const created = { draft_id: DRAFT, revision: 1, created: true };
    assert.equal(parseCreateAnswer({ data: created, error: null, status: 200 }).kind, "created");
    for (const status of [undefined, 201, 206]) assert.equal(parseCreateAnswer({ data: created, error: null, status }).kind, "unknown", `create at ${status}`);
    assert.equal(parseCreateAnswer({ data: null, error: { code: "23505" }, status: 409 }).kind, "refused");
    assert.equal(parseCreateAnswer({ data: null, error: { code: "23505" }, status: 500 }).kind, "unknown");
  });
});

/**
 * B2 Data API contract closure (G1 to G3). THE contract the draft layer acts on, written out HERE from its two sources and not
 * from any production constant:
 *   - the SQL (db/m1/02_private_drafts.sql): `save_profile_draft` raises PT409, 42501, 23514 and returns exactly
 *     `{draft_id, revision}` at the expected revision + 1; `create_profile_draft` raises 42501, 23514, 23505 and returns exactly
 *     `{draft_id, revision, created}`, a new draft at revision 1 (the column default);
 *   - PostgREST's error reference: 23505 -> 409; 42501 -> 403 for an authenticated request (401 otherwise); a custom PTxyz -> xyz;
 *     PGRST301 and PGRST303 (the JWT) -> 401; PGRST202 (no such function) -> 404; any other SQLSTATE -> 400 (so 23514 -> 400). An
 *     error body has `code`, `message`, and optionally `details` and `hint` (strings, or null).
 * Every request carries the CHECKED token, so a 42501 at 401 would mean the request was not treated as authenticated: it is not
 * the "not eligible" refusal (and, like every 401, it hides the editor).
 */
describe("the Data API contract: every allowed answer, and the answers next to them", () => {
  type Refusal = "conflict" | "not-eligible" | "invalid" | "unique-violation" | "token-refused" | "not-available";
  const CONTRACT: Record<"save_profile_draft" | "create_profile_draft", [code: string, status: number, kind: Refusal][]> = {
    save_profile_draft: [
      ["PT409", 409, "conflict"],
      ["42501", 403, "not-eligible"],
      ["23514", 400, "invalid"],
      ["PGRST301", 401, "token-refused"],
      ["PGRST303", 401, "token-refused"],
      ["PGRST202", 404, "not-available"],
    ],
    create_profile_draft: [
      ["42501", 403, "not-eligible"],
      ["23514", 400, "invalid"],
      ["23505", 409, "unique-violation"],
      ["PGRST301", 401, "token-refused"],
      ["PGRST303", 401, "token-refused"],
      ["PGRST202", 404, "not-available"],
    ],
  };
  const EVERY_CODE = ["PT409", "42501", "23514", "23505", "PGRST301", "PGRST303", "PGRST202", "PGRST302", "P0001", "22P02", "40001", "PT400"];
  const NEAR_STATUSES = [0, 200, 201, 204, 206, 301, 302, 304, 400, 401, 402, 403, 404, 405, 406, 409, 410, 412, 422, 429, 500, 502, 503, 504];
  const pgError = (code: string, extra: Record<string, unknown> = {}) => JSON.stringify({ code, message: "m", details: null, hint: null, ...extra });
  const sent = { draftId: DRAFT, expectedRevision: 3 };
  const save = (status: number, body: string) => parseSaveAnswer(sent, fromRpcHttp(status, body));
  const create = (status: number, body: string) => parseCreateAnswer(fromRpcHttp(status, body));
  const outcome = (answer: ReturnType<typeof parseSaveAnswer> | ReturnType<typeof parseCreateAnswer>) =>
    answer.kind === "refused" ? `refused:${answer.error.kind}` : answer.kind;

  for (const fn of ["save_profile_draft", "create_profile_draft"] as const) {
    const parse = fn === "save_profile_draft" ? save : create;
    test(`${fn}: every documented refusal, at its one status, is a definite refusal of its kind`, () => {
      for (const [code, status, kind] of CONTRACT[fn]) assert.equal(outcome(parse(status, pgError(code))), `refused:${kind}`, `${code} at ${status}`);
    });
    test(`${fn}: every code at every OTHER status, and every code the function never raises, is unknown`, () => {
      for (const code of EVERY_CODE) {
        for (const status of NEAR_STATUSES) {
          if (CONTRACT[fn].some(([c, s]) => c === code && s === status)) continue;
          const got = outcome(parse(status, pgError(code)));
          assert.ok(got === "unknown", `${fn}: ${code} at ${status} gave ${got}`);
        }
      }
    });
    test(`${fn}: an error body that is not PostgREST's shape names no code`, () => {
      const [code, status] = CONTRACT[fn][0];
      for (const body of [
        pgError(code, { draft_id: DRAFT }),
        pgError(code, { revision: 4 }),
        JSON.stringify({ code, message: 1 }),
        JSON.stringify({ code, details: { field: "bio" } }),
        JSON.stringify([{ code }]),
        JSON.stringify({ code: 409 }),
        `{"code":"${code}"`,
      ]) {
        assert.equal(outcome(parse(status, body)), "unknown", body);
      }
      // PostgREST's minimal verbosity (code and message only) is still the database's refusal.
      assert.equal(outcome(parse(status, JSON.stringify({ code, message: "m" }))), `refused:${CONTRACT[fn][0][2]}`, "minimal verbosity");
    });
  }

  test("save: confirmed ONLY by exactly `{draft_id, revision}`, this draft, the next revision, at 200", () => {
    assert.equal(outcome(save(200, JSON.stringify({ draft_id: DRAFT, revision: 4 }))), "saved");
    assert.equal(outcome(save(200, JSON.stringify({ revision: 4, draft_id: DRAFT }))), "saved", "key order is not meaning");
    for (const body of [
      { draft_id: DRAFT, revision: 4, code: "PT409" },
      { draft_id: DRAFT, revision: 4, error: "x" },
      { draft_id: DRAFT, revision: 4, message: "the draft has changed" },
      { draft_id: DRAFT, revision: 4, created: true },
      { draft_id: DRAFT, revision: 4, owner_user_id: B },
      { draft_id: B, revision: 4 },
      { draft_id: DRAFT, revision: 3 },
      { draft_id: DRAFT, revision: 5 },
      { draft_id: DRAFT, revision: 2 },
      { draft_id: DRAFT, revision: "4" },
      { draft_id: DRAFT, revision: 4.5 },
      { draft_id: DRAFT, revision: null },
      { draft_id: DRAFT },
      { revision: 4 },
      [{ draft_id: DRAFT, revision: 4 }],
    ]) {
      assert.equal(outcome(save(200, JSON.stringify(body))), "unknown", JSON.stringify(body));
    }
    for (const body of ["", "null", "true", "4", '"saved"', "not json", '{"draft_id":'])
      assert.equal(outcome(save(200, body)), "unknown", body);
    for (const status of [201, 202, 204, 206, 409, 500]) {
      assert.equal(outcome(save(status, JSON.stringify({ draft_id: DRAFT, revision: 4 }))), "unknown", String(status));
    }
  });

  test("create: `created: true` only at revision 1; `created: false` at any stored revision; exactly those three keys, at 200", () => {
    assert.equal(outcome(create(200, JSON.stringify({ draft_id: DRAFT, revision: 1, created: true }))), "created");
    assert.equal(outcome(create(200, JSON.stringify({ draft_id: DRAFT, revision: 7, created: false }))), "exists");
    assert.equal(outcome(create(200, JSON.stringify({ draft_id: DRAFT, revision: 1, created: false }))), "exists");
    for (const body of [
      { draft_id: DRAFT, revision: 2, created: true },
      { draft_id: DRAFT, revision: 0, created: true },
      { draft_id: DRAFT, revision: 0, created: false },
      { draft_id: DRAFT, revision: 1, created: "true" },
      { draft_id: DRAFT, revision: 1 },
      { draft_id: DRAFT, revision: 1, created: true, code: "23505" },
      { draft_id: DRAFT, revision: 1, created: true, owner_user_id: B },
      { draft_id: "not-a-uuid", revision: 1, created: true },
      { draft_id: DRAFT, revision: "1", created: true },
    ]) {
      assert.equal(outcome(create(200, JSON.stringify(body))), "unknown", JSON.stringify(body));
    }
    assert.equal(outcome(create(201, JSON.stringify({ draft_id: DRAFT, revision: 1, created: true }))), "unknown");
  });

  test("ANY 401 still hides the editor, whatever its code or body; only PGRST301/303 at 401 PROVE the token was refused", () => {
    for (const body of [pgError("PGRST301"), pgError("PGRST303"), pgError("PT409"), pgError("42501"), pgError("PGRST302"), "", "<html>", "{}"]) {
      const answer = fromRpcHttp(401, body);
      assert.equal(refusesToken(answer), true, body);
      const error = classifyDataError(answer);
      const proven = error?.kind === "token-refused" && error.proven;
      assert.equal(proven, body === pgError("PGRST301") || body === pgError("PGRST303"), body);
    }
    // G2: a token-refusal code on any other status is no refusal of the token, and does not hide.
    for (const status of [400, 403, 404, 500, 502, 503]) {
      const answer = fromRpcHttp(status, pgError("PGRST301"));
      assert.equal(refusesToken(answer), false, String(status));
      assert.equal(classifyDataError(answer)?.kind, "unknown", String(status));
    }
    // A body that never came, at 401: still hides; proves nothing.
    assert.equal(refusesToken(fromRpcHttp(401, undefined)), true);
  });

  test("the draft read obeys the same contract: a token-refusal code proves anything only at 401", () => {
    assert.deepEqual(parseDraftRead(fromDraftHttp(401, { readable: true, value: { code: "PGRST301", message: "m" } })), { kind: "token-refused", proven: true });
    for (const status of [400, 403, 500, 503]) {
      assert.deepEqual(parseDraftRead(fromDraftHttp(status, { readable: true, value: { code: "PGRST301", message: "m" } })), { kind: "unusable" }, String(status));
    }
    // An error body that is not PostgREST's shape names no code; at 401 it still hides, unproven.
    assert.deepEqual(parseDraftRead(fromDraftHttp(401, { readable: true, value: { code: "PGRST301", draft_id: DRAFT } })), { kind: "token-refused", proven: false });
  });
});
