/**
 * The Studio lab's own connection to the LOCAL backend. LOCAL DEVELOPMENT ONLY.
 *
 * It is the one place the lab touches Supabase's client library, and it is built from an explicit address and key (from
 * config.ts) and nothing else:
 *   - its own session, in `sessionStorage` under its own key: never the app's cookies, never `proxy.ts`'s session;
 *   - every request, the library's and the draft layer's own, goes through ONE fetch that refuses any address that is
 *     not the lab's: a request to another host cannot leave, whatever configuration or library default asks for it;
 *   - the draft layer is given the address and key for its token check, its draft reads and its draft saves; without
 *     them each would fall back to the app's `NEXT_PUBLIC_SUPABASE_*` (draft-backend.ts), which this file never reads.
 *
 * Passwords: `signIn` takes the password for the length of one call. It is never stored, returned, logged or put in an
 * error, and a failure is one fixed sentence.
 */

import { createClient } from "@supabase/supabase-js";

import { directDraftRows, directDraftRpcs, directTokenCheck, supabaseDraftBackend, type SupabaseLike } from "@/lib/draft-backend";
import type { Creations } from "@/lib/draft-create";
import { supabaseDraftAuth, type DraftEditorDeps } from "@/lib/draft-editor";
import { localOrigin } from "@/dev/studio-lab/local/config";
import { onlyTo, sessionParts, type AuthClient, type StudioConnection } from "@/studio/connection";

/** The lab's fictional athletes: `lab-a-` to `lab-d-`, twelve hex digits, a reserved test domain. Nothing else may sign in here. */
export const LOCAL_LAB_EMAIL = /^lab-[a-d]-[0-9a-f]{12}@example\.test$/;

export type LabSignIn = { ok: true } | { ok: false; message: string };

export type LocalLab = StudioConnection & {
  /** The password is used for this call and no longer. */
  signIn(email: string, password: string): Promise<LabSignIn>;
};

export type LocalLabOptions = {
  url: string;
  key: string;
  /** Where the session is kept. The browser's `sessionStorage`; tests give their own. */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** The transport. The global `fetch`; tests give a recording one. It is only ever called for the lab's own address. */
  fetcher?: typeof fetch;
};

export const SIGN_IN_FAILED = "Couldn’t sign in with those details.";

export function openLocalLab(options: LocalLabOptions): LocalLab {
  const origin = localOrigin(options.url);
  if (origin === null) throw new Error("the lab address is not this machine");
  const send = options.fetcher ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  const guarded = onlyTo(origin, send);
  const storage = options.storage ?? (globalThis as { sessionStorage?: Storage }).sessionStorage;
  if (!storage) throw new Error("the lab needs a session store");

  const client = createClient(origin, options.key, {
    auth: { storage, storageKey: "athlesite-studio-lab-local", persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    global: { fetch: guarded },
  });
  const deps: DraftEditorDeps = {
    backend: supabaseDraftBackend(
      client as unknown as SupabaseLike,
      undefined,
      directTokenCheck(guarded, origin, options.key),
      directDraftRows(guarded, origin, options.key),
      directDraftRpcs(guarded, origin, options.key)
    ),
    auth: supabaseDraftAuth(client as unknown as Parameters<typeof supabaseDraftAuth>[0]),
    // The editor shares one identity observer per set of creations, so each connection has its own: a connection opened
    // after another was dropped (a remount, React's development double-mount) must never inherit its observer.
    creations: new Map() as Creations,
  };

  const session = sessionParts(client as unknown as AuthClient, origin, options.key, guarded);

  return {
    deps,
    media: session.media,
    ownerId: session.ownerId,
    signOut: session.signOut,
    initializeAdult: session.initializeAdult,
    async signIn(email, password) {
      // Checked before anything is sent: a real person's address, or anyone's password, never leaves the page here.
      if (!LOCAL_LAB_EMAIL.test(email)) return { ok: false, message: SIGN_IN_FAILED };
      await session.signedOut();
      try {
        const { error } = await client.auth.signInWithPassword({ email, password });
        return error ? { ok: false, message: SIGN_IN_FAILED } : { ok: true };
      } catch {
        return { ok: false, message: SIGN_IN_FAILED };
      }
    },
    async dispose() {
      try {
        await client.auth.stopAutoRefresh();
      } catch {
        // Nothing more to stop.
      }
    },
  };
}
