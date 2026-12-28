/**
 * The product's connection for the Studio: the app's own signed-in session (the cookie the rest of the app uses) and the app's own
 * project. Every draft and photo request goes only to that project's address, as the athlete, under the database's rules.
 */

import { directDraftRows, directDraftRpcs, directTokenCheck, supabaseDraftBackend, type SupabaseLike } from "@/lib/draft-backend";
import type { Creations } from "@/lib/draft-create";
import { supabaseDraftAuth } from "@/lib/draft-editor";
import { createClient } from "@/lib/supabase/client";
import { getSupabasePublishableKey, getSupabaseUrl } from "@/lib/supabase/env";
import { onlyTo, sessionParts, type AuthClient, type StudioConnection } from "@/studio/connection";

export function openAppStudio(): StudioConnection {
  const origin = new URL(getSupabaseUrl()).origin;
  const key = getSupabasePublishableKey();
  const guarded = onlyTo(origin, (input, init) => globalThis.fetch(input, init));
  const client = createClient();
  const { media, ownerId, signOut, initializeAdult } = sessionParts(client as unknown as AuthClient, origin, key, guarded);
  return {
    deps: {
      backend: supabaseDraftBackend(client as unknown as SupabaseLike, undefined, directTokenCheck(guarded, origin, key), directDraftRows(guarded, origin, key), directDraftRpcs(guarded, origin, key)),
      auth: supabaseDraftAuth(client as unknown as Parameters<typeof supabaseDraftAuth>[0]),
      // One set per connection, so a remount never inherits the identity observer of a connection that was dropped.
      creations: new Map() as Creations,
    },
    media,
    ownerId,
    signOut,
    initializeAdult,
    // The client is the app's, shared with the rest of the page: nothing of it is stopped here.
    dispose: async () => undefined,
  };
}
