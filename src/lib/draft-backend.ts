"use client";

/**
 * The draft client's connection to Supabase, as the signed-in athlete in the browser.
 *
 * NOT CONNECTED: see draft-client.ts. Every call runs under row-level security and the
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
import type { BackendResponse, DraftBackend } from "@/lib/draft-client";

type AuthFailure = { name?: string; status?: number } | null;
type Request = PromiseLike<BackendResponse> & {
  setHeader(name: string, value: string): Request;
  abortSignal(signal: AbortSignal): Request;
};

export const REQUEST_LIMIT_MS = 30_000;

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

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no answer in time")), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** The parts of the Supabase client used here, so a test can stand in for it. */
export type SupabaseLike = {
  auth: {
    getSession(): Promise<{ data: { session: { access_token: string } | null }; error: AuthFailure }>;
    getUser(token: string): Promise<{ data: { user: { id: string } | null }; error: AuthFailure }>;
  };
  rpc(name: string, args?: Record<string, unknown>): Request;
  from(table: string): {
    select(columns: string): { eq(column: string, value: string): { maybeSingle(): Request } };
  };
};

/** The Auth server said no, as opposed to not answering. */
const isSignedOut = (error: NonNullable<AuthFailure>) =>
  error.status === 401 || error.status === 403 || error.name === "AuthSessionMissingError";

export function supabaseDraftBackend(
  client: SupabaseLike = createClient() as unknown as SupabaseLike,
  limitMs = REQUEST_LIMIT_MS
): DraftBackend {
  return {
    async signIn() {
      const { data: held, error: sessionError } = await within(client.auth.getSession(), limitMs);
      if (sessionError && !isSignedOut(sessionError)) throw new Error("the session cannot be read");
      const token = held.session?.access_token;
      if (!token) return null;

      const { data, error } = await within(client.auth.getUser(token), limitMs);
      if (error && !isSignedOut(error)) throw new Error("the sign-in cannot be checked");
      if (error || !data.user) return null;
      const userId = data.user.id;

      const send = async (request: Request, withdrawn?: AbortSignal) => {
        // The signal stops the request. The second limit covers any wait the library makes
        // before it listens to the signal.
        const { data: body, error: failure, status } = await within(
          Promise.resolve(
            request
              .setHeader("Authorization", `Bearer ${token}`)
              .abortSignal(withdrawn ? anyOf(AbortSignal.timeout(limitMs), withdrawn) : AbortSignal.timeout(limitMs))
          ),
          limitMs
        );
        return { data: body, error: failure, status };
      };
      return {
        userId,
        rpc: (name, args, signal) => send(client.rpc(name, args), signal),
        draftRow: (columns) =>
          send(client.from("athlete_profile_drafts").select(columns).eq("owner_user_id", userId).maybeSingle()),
      };
    },
  };
}
