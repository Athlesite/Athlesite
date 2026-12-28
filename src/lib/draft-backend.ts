"use client";

/**
 * The draft client's connection to Supabase, as the signed-in athlete in the browser.
 *
 * Used by the Studio, which the app shows only while its pilot switch is on (studio-pilot.ts; off by default). Every call runs under row-level security and the
 * database functions; there is no privileged key here.
 *
 * Each sign-in is read once and its own access token is put on every request made
 * through it. Without that, the library uses whatever session the browser holds when the
 * request leaves, which another tab may have changed since the owner was checked.
 *
 * Every wait has a limit, so a request that never answers ends as unknown (a write) or
 * unavailable (a read or a sign-in check) and cannot leave the editor saving for ever.
 */

import { createClient } from "@/lib/supabase/client";
import { getSupabasePublishableKey, getSupabaseUrl } from "@/lib/supabase/env";
import { directTokenCheck, type TokenCheck } from "@/lib/token-check";
import { anyOf, uncheckedSignIn, type BackendResponse, type DraftBackend } from "@/lib/draft-client";
import {
  authLibraryFailure,
  classifyAuthLibraryAnswer,
  fromDraftHttp,
  fromRpcHttp,
  isUserId,
  lateIdentity,
  UNTRUSTED_LATE,
  type AuthBody,
  type AuthCheck,
} from "@/lib/draft-boundary";

export { anyOf };
export { directTokenCheck, type TokenCheck };

type AuthFailure = { name?: string; status?: number } | null;
type Request = PromiseLike<BackendResponse> & {
  setHeader(name: string, value: string): Request;
  abortSignal(signal: AbortSignal): Request;
};

export const REQUEST_LIMIT_MS = 30_000;

/** The error `within` rejects with when its time is up: told apart from any other failure (B2 review 13). */
const DEADLINE = Symbol("deadline");
const isDeadline = (failure: unknown) => typeof failure === "object" && failure !== null && DEADLINE in failure;

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error("no answer in time"), { [DEADLINE]: true })), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** The parts of the Supabase client used here, so a test can stand in for it. */
export type SupabaseLike = {
  auth: {
    getSession(): Promise<{ data: { session: { access_token: string; user?: { id: string } } | null }; error: AuthFailure }>;
    getUser(token: string): Promise<{ data: { user: { id: string } | null }; error: AuthFailure }>;
  };
  rpc(name: string, args?: Record<string, unknown>): Request;
  from(table: string): {
    select(columns: string): { eq(column: string, value: string): { limit(count: number): Request } };
  };
};

/** A Supabase client's own auth-js `getUser`, classified (for a client given directly, as tests do). */
export function libraryTokenCheck(auth: Pick<SupabaseLike["auth"], "getUser">): TokenCheck {
  return {
    async check(token) {
      try {
        return classifyAuthLibraryAnswer(await auth.getUser(token));
      } catch {
        // The library failed on the answer itself (auth-js throws on an HTTP 200 with `null`): B2 review 13.
        return authLibraryFailure();
      }
    },
  };
}

/**
 * The tab's one backend for the app: every editor of the tab must share one, so they share one identity
 * observer (draft-identity.ts `sharedIdentity`). Made on first use, in the browser.
 */
let tabBackend: DraftBackend | undefined;

export function tabDraftBackend(make: () => DraftBackend = () => supabaseDraftBackend()): DraftBackend {
  return (tabBackend ??= make());
}

/**
 * Reads one athlete's draft row with a pinned token. The answer is normalised at the boundary.
 * CONTRACT: it settles by itself when `signal` fires, whatever the transport does (a rejection if nothing had answered
 * yet; the answer so far, classified, if the status had already arrived): the adapter relies on it.
 */
export type DraftRows = {
  read(columns: string, ownerUserId: string, token: string, signal: AbortSignal): Promise<BackendResponse>;
};

/** The project URL without trailing slashes, as the Supabase client resolves its endpoints (B2-S1 final checkpoint). */
const withoutTrailingSlashes = (url: string) => url.replace(/\/+$/, "");

/**
 * `work`, or a rejection the moment `signal` fires: so a read settles by its own deadline or withdrawal, whatever its
 * transport does (a stand-in `fetch` that ignores the signal included).
 */
function raced<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error("the draft read was stopped"));
    if (signal.aborted) {
      void work.catch(() => undefined);
      return stop();
    }
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** How much longer than the read's own deadline the adapter waits, so only a `DraftRows` that breaks its contract is cut off here. */
const SETTLE_MARGIN_MS = 1000;

/**
 * The draft read as one narrow, direct Data API request (B2-S1 review 5), so its RAW status is classified: postgrest-js
 * rewrites a 404 with `[]` into a 200 with `[]`, which would read as "no draft". It is the request the client library
 * made (supabase-js 2.116.0 `.from("athlete_profile_drafts").select(columns).eq("owner_user_id", id).limit(2)`):
 *   - the same URL and query (`select` without whitespace, as postgrest-js cleans it; the owner filter; two rows at most);
 *   - the same authority: the publishable key as `apikey`, and the token the sign-in check verified as `Bearer`, so the
 *     same row-level security decides;
 *   - the same schema (`Accept-Profile: public`, supabase-js's default) and JSON;
 *   - no cache, no cookies, and the caller's withdrawal and time limit as the abort signal.
 * It does not retry (postgrest-js may): a failed read is "unavailable", and the next read asks again.
 * It settles by itself when `signal` fires (B2-S1 final checkpoint, should-fix 2):
 *   - before any answer: it rejects ("no answer", which every caller takes as such), and the request is stopped;
 *   - once the status has arrived but the body has not: the status is classified without the body, so a 401 whose body
 *     stalls is a refused token (hidden, and proving nothing about a write) rather than "no answer", which would leave
 *     the draft shown until the outer deadline. Any other stalled body is an unreadable answer: an error, never "no draft".
 * A read already withdrawn sends nothing.
 */
export function directDraftRows(
  fetcher: typeof fetch = (input, init) => fetch(input, init),
  url: string = getSupabaseUrl(),
  key: string = getSupabasePublishableKey()
): DraftRows {
  return {
    async read(columns, ownerUserId, token, signal) {
      // The owner is always a verified UUID here (the sign-in check); refused otherwise, so no filter can be injected.
      if (!isUserId(ownerUserId)) throw new Error("the draft read needs a verified account");
      if (signal.aborted) throw new Error("the draft read was withdrawn before it left");
      const query = new URLSearchParams();
      query.set("select", columns.replace(/\s/g, ""));
      query.set("owner_user_id", `eq.${ownerUserId}`);
      query.set("limit", "2");
      const response = await raced(
        fetcher(`${withoutTrailingSlashes(url)}/rest/v1/athlete_profile_drafts?${query.toString()}`, {
          method: "GET",
          headers: { apikey: key, Authorization: `Bearer ${token}`, Accept: "application/json", "Accept-Profile": "public" },
          cache: "no-store",
          credentials: "omit",
          // As for the Auth check: a followed redirect to a route answering `200 []` would read as a genuine "no draft"
          // and could settle an unknown save. With "error" the request is refused: "no answer" (final corrective pass,
          // finding 2). postgrest-js leaves the redirect mode at its default, `follow`.
          redirect: "error",
          signal,
        }),
        signal
      );
      let body: AuthBody;
      try {
        body = { readable: true, value: await raced(response.json(), signal) };
      } catch {
        body = { readable: false };
        void response.body?.cancel().catch(() => undefined);
      }
      return fromDraftHttp(response.status, body);
    },
  };
}

/**
 * Calls one database function with a pinned token. The answer is normalised at the boundary (`fromRpcHttp`).
 * CONTRACT, as for `DraftRows`: it settles by itself when `signal` fires; and it NEVER resends.
 */
export type DraftRpcs = {
  call(name: string, args: Record<string, unknown> | undefined, token: string, signal: AbortSignal): Promise<BackendResponse>;
};

/** The names the draft layer calls: a bare identifier, so nothing can be added to the path. */
const FUNCTION_NAME = /^[a-z_][a-z0-9_]*$/;

/** No answer at all, shaped as postgrest-js shapes a failed fetch: status 0, an empty code. Never a confirmation. */
const noAnswer = (details: string): BackendResponse => ({ data: null, error: { code: "", details }, status: 0 });

/**
 * Every database function call (`save_profile_draft`, `create_profile_draft`, `participation_status`) as one narrow, direct
 * Data API request (B2 integrated review, finding 1). Through the client library a redirect was FOLLOWED (postgrest-js
 * leaves `fetch` at its default) and whatever answered it with the right draft id at the next revision confirmed a save.
 * It is the request the library made (supabase-js 2.116.0 `.rpc(name, args)`, with the token set as the adapter set it):
 *   - `POST {url}/rest/v1/rpc/{name}`, the arguments as the JSON body (`{}` when there are none, bigints as strings);
 *   - the same authority: the publishable key as `apikey`, and the token the sign-in check verified as `Bearer`, so the
 *     same row-level security and the same database functions decide;
 *   - the same schema (`Content-Profile: public`, supabase-js's default for a POST) and JSON;
 *   - no cookies, no cache, and the caller's withdrawal and time limit as the abort signal;
 *   - `redirect: "error"`: a redirect is refused, which is "no answer", never a confirmation.
 * It does not retry, as postgrest-js does not for a POST: an answer that may have been lost is read back by the caller,
 * never resent. It settles by itself when `signal` fires: before any answer as "no answer"; once the status has arrived but
 * the body has not, the status is classified without the body (`fromRpcHttp`). A call already withdrawn sends nothing.
 */
export function directDraftRpcs(
  fetcher: typeof fetch = (input, init) => fetch(input, init),
  url: string = getSupabaseUrl(),
  key: string = getSupabasePublishableKey()
): DraftRpcs {
  return {
    async call(name, args, token, signal) {
      if (!FUNCTION_NAME.test(name)) throw new Error("not a database function the draft layer calls");
      if (signal.aborted) return noAnswer("the call was withdrawn before it left");
      let response: Response;
      try {
        response = await raced(
          fetcher(`${withoutTrailingSlashes(url)}/rest/v1/rpc/${name}`, {
            method: "POST",
            headers: { apikey: key, Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Content-Profile": "public" },
            body: JSON.stringify(args ?? {}, (_, value) => (typeof value === "bigint" ? value.toString() : value)),
            cache: "no-store",
            credentials: "omit",
            redirect: "error",
            signal,
          }),
          signal
        );
      } catch {
        // A refused redirect, a network failure, a withdrawal or the deadline: the request may or may not have reached the
        // database. Unknown, for a write: read back, never resent from here.
        return noAnswer("the call got no answer");
      }
      let text: string | undefined;
      try {
        text = await raced(response.text(), signal);
      } catch {
        void response.body?.cancel().catch(() => undefined);
      }
      return fromRpcHttp(response.status, text);
    },
  };
}

/**
 * A given client's own `rpc` (postgrest-js), for TESTS that stand in for the client, as `libraryTokenCheck` is for token
 * checks. The app never uses it: it follows redirects (B2 integrated review, finding 1).
 */
export function libraryDraftRpcs(client: Pick<SupabaseLike, "rpc">): DraftRpcs {
  return {
    async call(name, args, token, signal) {
      const { data, error, status } = await client.rpc(name, args).setHeader("Authorization", `Bearer ${token}`).abortSignal(signal);
      return { data, error, status };
    },
  };
}

/**
 * `checker` checks tokens: `directTokenCheck` unless one is given, whatever client is given (B2-S1 review 7: a real
 * client's auth-js `getUser(token)` can remove the browser's current session). Tests that want a client's auth-js pass
 * `libraryTokenCheck(client.auth)` explicitly. The direct check is made on first use, so a test client never needs the
 * environment unless it really checks a token that way. `rows` reads the draft row: `directDraftRows` unless given
 * (B2-S1 review 5), likewise made on first use. `rpcs` calls the database functions: `directDraftRpcs` unless given
 * (B2 integrated review, finding 1), likewise; tests that want a client's own `rpc` pass `libraryDraftRpcs(client)`.
 */
export function supabaseDraftBackend(
  given?: SupabaseLike,
  limitMs = REQUEST_LIMIT_MS,
  checker?: TokenCheck,
  rows?: DraftRows,
  rpcs?: DraftRpcs
): DraftBackend {
  const client = given ?? (createClient() as unknown as SupabaseLike);
  let direct: TokenCheck | undefined;
  const tokens: TokenCheck = checker ?? { check: (token) => (direct ??= directTokenCheck()).check(token) };
  let directRows: DraftRows | undefined;
  const reader = (): DraftRows => rows ?? (directRows ??= directDraftRows());
  let directRpcs: DraftRpcs | undefined;
  const caller = (): DraftRpcs => rpcs ?? (directRpcs ??= directDraftRpcs());
  return {
    async signIn() {
      const { data: held, error: sessionError } = await within(client.auth.getSession(), limitMs);
      // The browser's own session store could not be read (anything but "no session"): no account can be told.
      if (sessionError && classifyAuthLibraryAnswer({ data: null, error: sessionError }).kind !== "signed-out") {
        throw new Error("the session cannot be read");
      }
      const token = held.session?.access_token;
      if (!token) return null;
      // Read from the browser's own storage: no network needed. Unverified, it can only hide.
      const storedId = held.session?.user?.id;
      const stored = isUserId(storedId) ? storedId : undefined;
      // A late Auth answer is passed on whether or not the stored session names an account (B1 review).
      const unchecked = (late?: Promise<string | null | undefined>) =>
        typeof stored === "string" ? uncheckedSignIn(stored, late) : Object.assign(new Error("the sign-in cannot be checked"), { late });

      let check: AuthCheck;
      const asked = Promise.resolve().then(() => tokens.check(token));
      try {
        check = await within(asked, limitMs);
      } catch (failure) {
        // Not out of time: the checker itself failed. No answer about anyone: hidden, nothing dropped, and the stored
        // session is NOT offered as a hint (it would keep the draft shown) (B2 review 13).
        if (!isDeadline(failure)) throw new Error("the Auth answer could not be read");
        // Out of time, but the Auth server may still answer: that answer is passed on, classified the same way, not
        // thrown away. Nothing late can establish an account the observer would not accept on time.
        throw unchecked(asked.then(lateIdentity, () => UNTRUSTED_LATE));
      }
      let userId: string;
      switch (check.kind) {
        case "authenticated":
          userId = check.userId;
          break;
        case "signed-out":
          return null;
        case "unavailable":
          // No answer: the stored session may hint (it can only hide), as offline.
          throw unchecked();
        case "untrusted":
          // An answer that came but cannot be relied on: no hint, so the draft hides; nothing is dropped (B2 reviews 12, 14).
          throw new Error("the Auth answer could not be trusted");
      }

      return {
        userId,
        /**
         * Directly (B2 integrated review, finding 1), with the same withdrawal and time limit as every other request. The
         * call settles by itself at the deadline or on withdrawal (see `DraftRpcs`); the outer wait, a little longer, is only
         * for a transport that breaks that contract.
         */
        rpc: (name, args, signal) =>
          within(
            caller().call(name, args, token, signal ? anyOf(AbortSignal.timeout(limitMs), signal) : AbortSignal.timeout(limitMs)),
            limitMs + SETTLE_MARGIN_MS
          ),
        /**
         * Read as a list, directly, so "no draft" is only ever a 200 with an empty list (B2 reviews 12 and 13; B2-S1
         * review 5: through the client library a 404 with `[]` read the same). The same withdrawal and time limits as
         * every other request.
         */
        draftRow: (columns, signal) =>
          // The read settles by itself at the deadline or on withdrawal (see `DraftRows`); the outer wait, a little longer,
          // is only for a reader that breaks that contract.
          within(
            reader().read(columns, userId, token, signal ? anyOf(AbortSignal.timeout(limitMs), signal) : AbortSignal.timeout(limitMs)),
            limitMs + SETTLE_MARGIN_MS
          ),
      };
    },
  };
}
