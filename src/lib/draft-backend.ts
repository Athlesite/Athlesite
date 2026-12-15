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
 */

import { createClient } from "@/lib/supabase/client";
import type { BackendResponse, DraftBackend } from "@/lib/draft-client";

type AuthFailure = { name?: string; status?: number } | null;
type Request = { setHeader(name: string, value: string): PromiseLike<BackendResponse> };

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

export function supabaseDraftBackend(client: SupabaseLike = createClient() as unknown as SupabaseLike): DraftBackend {
  return {
    async signIn() {
      const { data: held, error: sessionError } = await client.auth.getSession();
      if (sessionError && !isSignedOut(sessionError)) throw new Error("the session cannot be read");
      const token = held.session?.access_token;
      if (!token) return null;

      const { data, error } = await client.auth.getUser(token);
      if (error && !isSignedOut(error)) throw new Error("the sign-in cannot be checked");
      if (error || !data.user) return null;
      const userId = data.user.id;

      const send = async (request: Request) => {
        const { data: body, error: failure, status } = await request.setHeader("Authorization", `Bearer ${token}`);
        return { data: body, error: failure, status };
      };
      return {
        userId,
        rpc: (name, args) => send(client.rpc(name, args)),
        draftRow: (columns) =>
          send(client.from("athlete_profile_drafts").select(columns).eq("owner_user_id", userId).maybeSingle()),
      };
    },
  };
}
