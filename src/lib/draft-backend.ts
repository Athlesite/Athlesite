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
import { anyOf, uncheckedSignIn, type BackendResponse, type DraftBackend } from "@/lib/draft-client";

export { anyOf };

type AuthFailure = { name?: string; status?: number } | null;
type Request = PromiseLike<BackendResponse> & {
  setHeader(name: string, value: string): Request;
  abortSignal(signal: AbortSignal): Request;
};

export const REQUEST_LIMIT_MS = 30_000;

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no answer in time")), ms);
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
      // Read from the browser's own storage: no network needed. Unverified, it can only hide.
      const stored = held.session?.user?.id;
      const unchecked = () => (typeof stored === "string" ? uncheckedSignIn(stored) : new Error("the sign-in cannot be checked"));

      let answer: Awaited<ReturnType<SupabaseLike["auth"]["getUser"]>>;
      try {
        answer = await within(client.auth.getUser(token), limitMs);
      } catch {
        throw unchecked();
      }
      const { data, error } = answer;
      if (error && !isSignedOut(error)) throw unchecked();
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
        draftRow: (columns, signal) =>
          send(client.from("athlete_profile_drafts").select(columns).eq("owner_user_id", userId).maybeSingle(), signal),
      };
    },
  };
}
