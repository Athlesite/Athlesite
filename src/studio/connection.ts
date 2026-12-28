/**
 * What a connected Studio needs from whoever connects it, and the parts the app's connection (app/client.ts) and the lab's
 * (dev/studio-lab/local/lab-client.ts) share. No configuration is read here.
 */

import type { DraftEditorDeps } from "@/lib/draft-editor";
import type { MediaTransport } from "@/lib/draft-media";
import type { InitializeAdultParticipationResult } from "@/lib/participation";

export type StudioConnection = {
  deps: DraftEditorDeps;
  /** Ends the session and reports whether it is really gone from this browser. */
  signOut(): Promise<{ ok: boolean }>;
  /** The adult statement, as the signed-in athlete. Fails closed: any error is "refused". The database decides. */
  initializeAdult(attestationVersion: string, termsVersion: string, privacyVersion: string): Promise<InitializeAdultParticipationResult>;
  /** How photo requests reach storage: one guarded fetch and the athlete's own token, asked for on every request. */
  media: MediaTransport;
  /** The signed-in athlete's id now, or null. Read from the session, never typed in. */
  ownerId(): Promise<string | null>;
  /** The connection is not used after this. */
  dispose(): Promise<void>;
};

/**
 * A fetch that sends only to `origin`. Anything else, or anything it cannot read as an address, is refused before it is
 * handed to `send`, so no configuration mistake and no library default can take a request to another host.
 */
export function onlyTo(origin: string, send: typeof fetch): typeof fetch {
  return (input, init) => {
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let host: string;
    try {
      host = new URL(target).origin;
    } catch {
      return Promise.reject(new TypeError("the Studio sends nothing to an address it cannot read"));
    }
    if (host !== origin) return Promise.reject(new TypeError("the Studio sends nothing to another address"));
    // A redirect is never followed: the address was checked, and a redirect would send the request somewhere it was not.
    return send(input, { ...init, redirect: "error" });
  };
}

type Session = { access_token: string; user: { id: string } };
/** The little of a Supabase client that is used here. */
export type AuthClient = {
  auth: {
    getSession(): Promise<{ data: { session: Session | null } }>;
    signOut(options?: { scope: "local" }): Promise<{ error: unknown }>;
  };
  rpc(name: string, args: Record<string, string>): PromiseLike<{ data: unknown; error: unknown }>;
};

/** The parts of a connection that are the same for every client. `origin`, `key` and `fetcher` are for photo requests. */
export function sessionParts(client: AuthClient, origin: string, key: string, fetcher: typeof fetch) {
  const sessionNow = async () => {
    try {
      return (await client.auth.getSession()).data.session;
    } catch {
      return null;
    }
  };
  const gone = async () => {
    try {
      return (await client.auth.getSession()).data.session === null;
    } catch {
      return false;
    }
  };
  /** The server's logout may fail (it is down, say): the stored session is then cleared here anyway, and `ok` is true only if it is confirmed gone. */
  const signOutOnce = async (): Promise<{ ok: boolean }> => {
    try {
      const { error } = await client.auth.signOut();
      if (!error && (await gone())) return { ok: true };
    } catch {
      // Fall through to clearing this browser's own copy.
    }
    try {
      await client.auth.signOut({ scope: "local" });
    } catch {
      // Whether it is gone is decided below, not here.
    }
    return { ok: await gone() };
  };
  /** A sign-out that is still resolving: a sign-in waits for it, so two accounts are never signed in at once. */
  let leaving: Promise<{ ok: boolean }> | null = null;
  const media: MediaTransport = { origin, key, fetch: fetcher, token: async () => (await sessionNow())?.access_token ?? null };
  return {
    media,
    ownerId: async () => (await sessionNow())?.user.id ?? null,
    signedOut: async () => { await leaving?.catch(() => undefined); },
    signOut: () => (leaving ??= signOutOnce().finally(() => { leaving = null; })),
    async initializeAdult(attestationVersion: string, termsVersion: string, privacyVersion: string): Promise<InitializeAdultParticipationResult> {
      try {
        const { data, error } = await client.rpc("initialize_adult_participation", { p_attestation_version: attestationVersion, p_terms_version: termsVersion, p_privacy_version: privacyVersion });
        return error ? "refused" : (data as InitializeAdultParticipationResult);
      } catch {
        return "refused";
      }
    },
  };
}
