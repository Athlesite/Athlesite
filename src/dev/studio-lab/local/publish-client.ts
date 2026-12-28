/**
 * The Studio lab's way to its LOCAL backend's publisher. LOCAL DEVELOPMENT ONLY.
 *
 * It uses the lab's one guarded transport (lab-client.ts `media`): this machine only, the signed-in athlete's own token.
 * It sends the five reviewed values and nothing else: no account id, photo path or bucket.
 *
 * An answer is a success or a refusal only when it says so in the shape this file knows. Everything else, a lost connection, a
 * time limit, a server error, an answer that cannot be read, is "uncertain".
 */

import type { MediaTransport } from "@/lib/draft-media";
import { REQUEST_LIMIT_MS, isObject, ownPage, sender } from "@/studio/own-page";
import { WAITING_TEXT, type PublishAnswer, type PublishPort, type PublishRequest, type Refusal } from "@/studio/shell/publishing";

export const PUBLISH_LIMIT_MS = REQUEST_LIMIT_MS;

/** The database's reasons (db/m1/04) and the publisher's own, as the Studio's. */
export function refusalOf(code: unknown, detail: unknown): { why: Refusal; field?: string } | null {
  if (code === "PT409") {
    if (detail === "draft") return { why: "draft-changed" };
    if (detail === "live") return { why: "page-changed" };
    if (detail === "photo-missing") return { why: "photo" };
    return null; // one attempt ended; that alone does not say that nothing was or will be published (db/m1/08)
  }
  if (code === "PHOTO") return { why: "photo" };
  if (code === "PT503") return { why: "off" };
  if (code === "42501") return { why: "not-eligible" };
  if (code === "SIGN_IN") return { why: "signed-out" };
  if (code === "23505") return { why: "username-taken" };
  if (code === "PT429") return { why: "too-many" };
  if (code === "23514") return detail === "slug:locked" ? { why: "username-locked" } : { why: "needs-attention", ...(typeof detail === "string" ? { field: detail.split(/[:.]/)[0] } : {}) };
  return null;
}

export function answerOf(body: unknown): PublishAnswer {
  if (isObject(body)) {
    if (body.outcome === "published" && typeof body.still_published === "boolean") return { kind: "published", stillPublished: body.still_published };
    if (body.outcome === "refused") {
      const refusal = refusalOf(body.code, body.detail);
      if (refusal) return { kind: "refused", ...refusal };
    }
    if (body.outcome === "unknown") {
      const obstacle = refusalOf(body.code, body.detail)?.why;
      if (obstacle && obstacle in WAITING_TEXT) return { kind: "uncertain", because: obstacle };
    }
  }
  return { kind: "uncertain" };
}

export function localPublishPort(transport: MediaTransport, ownerId: () => Promise<string | null>, limitMs = PUBLISH_LIMIT_MS): PublishPort {
  const send = sender(transport, limitMs);
  const attempt = (r: PublishRequest) => ({ p_draft_id: r.draftId, p_draft_revision: r.draftRevision, p_live_id: r.liveId, p_live_revision: r.liveRevision, p_hero_sha256: r.heroSha256 });

  return {
    ...ownPage(send, ownerId),
    async publish(request) {
      const answer = await send("/__publisher/publish", "POST", attempt(request));
      // Nothing left this tab, and yet another one may be publishing the same review: so not "nothing was published".
      return answer === undefined ? { kind: "uncertain", because: "signed-out" } : answerOf(answer?.body);
    },
    async check(request) {
      const answer = await send("/__publisher/check", "POST", attempt(request));
      // Not being signed in says nothing about what became of the attempt.
      return answer == null || answer.status === 401 ? { kind: "uncertain" } : answerOf(answer.body);
    },
    address: (slug) => `/studio-lab/public/${encodeURIComponent(slug)}`,
  };
}
