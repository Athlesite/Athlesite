"use client";

/**
 * The draft client's connection to Supabase, as the signed-in athlete in the browser.
 *
 * NOT CONNECTED: see draft-client.ts. Every call runs under row-level security and the
 * database functions; there is no privileged key here.
 */

import { createClient } from "@/lib/supabase/client";
import type { BackendResponse, DraftBackend } from "@/lib/draft-client";

/** The parts of the Supabase client used here, so a test can stand in for it. */
type SupabaseLike = {
  auth: { getUser(): Promise<{ data: { user: { id: string } | null }; error: unknown }> };
  rpc(name: string, args?: Record<string, unknown>): PromiseLike<BackendResponse>;
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): { maybeSingle(): PromiseLike<BackendResponse> };
    };
  };
};

export function supabaseDraftBackend(client: SupabaseLike = createClient() as unknown as SupabaseLike): DraftBackend {
  return {
    async userId() {
      const { data, error } = await client.auth.getUser();
      return error ? null : (data.user?.id ?? null);
    },
    async rpc(name, args) {
      const { data, error, status } = await client.rpc(name, args);
      return { data, error, status };
    },
    async draftRow(ownerUserId, columns) {
      const { data, error, status } = await client
        .from("athlete_profile_drafts")
        .select(columns)
        .eq("owner_user_id", ownerUserId)
        .maybeSingle();
      return { data, error, status };
    },
  };
}
