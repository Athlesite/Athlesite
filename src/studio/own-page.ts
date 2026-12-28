/**
 * The athlete's own live page: whether it is up, and taking it down. Both are the athlete's own requests under the database's
 * rules, and neither is publishing. Used by the app and the lab.
 */

import type { MediaTransport } from "@/lib/draft-media";
import type { LivePage, PublishPort } from "@/studio/shell/publishing";

export const REQUEST_LIMIT_MS = 30_000;

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Undefined: nothing was sent, because nobody is signed in. Null: sent, and no usable answer. */
export type Answer = { ok: boolean; status: number; body: unknown } | null | undefined;
export type Send = (path: string, method: "GET" | "POST", body?: unknown) => Promise<Answer>;

export function sender(transport: MediaTransport, limitMs = REQUEST_LIMIT_MS): Send {
  return async (path, method, body) => {
    const token = await transport.token();
    if (!token) return undefined;
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), limitMs);
    try {
      const response = await transport.fetch(transport.origin + path, {
        method, signal: limit.signal, credentials: "omit", cache: "no-store",
        headers: { apikey: transport.key, authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { ok: response.ok, status: response.status, body: await response.json() };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}

export function ownPage(send: Send, ownerId: () => Promise<string | null>): Pick<PublishPort, "live" | "unpublish"> {
  return {
    async live() {
      const owner = await ownerId();
      if (!owner) return "unknown";
      const answer = await send(`/rest/v1/athlete_profiles?select=id,revision,slug,is_published&owner_user_id=eq.${encodeURIComponent(owner)}&limit=2`, "GET");
      if (!answer?.ok || !Array.isArray(answer.body) || answer.body.length > 1) return "unknown";
      const row: unknown = answer.body[0];
      if (row === undefined) return null;
      if (!isObject(row) || typeof row.id !== "string" || !Number.isInteger(row.revision) || typeof row.slug !== "string" || typeof row.is_published !== "boolean") return "unknown";
      return { id: row.id, revision: row.revision, slug: row.slug, isPublished: row.is_published } as LivePage;
    },
    async unpublish() {
      const answer = await send("/rest/v1/rpc/unpublish_own_profile", "POST", {});
      if (answer === undefined) return "refused";
      return answer === null || answer.status >= 500 ? "uncertain" : answer.ok ? "done" : "refused";
    },
  };
}
