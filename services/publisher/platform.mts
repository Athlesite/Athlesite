/**
 * The publisher's only way out: HTTP to Auth, the Data API and Storage of one platform. No database connection.
 *
 * TWO IDENTITIES, never mixed. What the athlete may do is asked with the athlete's own token: who they are, begin_publication, and
 * reading their private photo. What the publisher may do is asked with its own key: commit, status, cleanup, and one named published photo.
 *
 * EVERY ANSWER IS ONE OF A FEW. "refused" is said only for a verdict of the database that this file knows. A lost connection, a time
 * limit, an error of the server, an answer that cannot be read: all are "lost", and mean neither success nor failure. Nothing here
 * tries again by itself.
 */
import { directTo, type Send } from "./direct.mts";
import { MAX_PHOTO_BYTES } from "./photo.mts";

export const DRAFT_BUCKET = "athlete-media-drafts";
export const PUBLISHED_BUCKET = "athlete-media-published";

export type Verdict = { code: string; detail: string | null };
export type Answer = { kind: "ok"; value: unknown } | ({ kind: "refused" } & Verdict) | { kind: "signed-out" } | { kind: "lost" };

const LOST = { kind: "lost" } as const;
/** What 04 and 08 say on purpose. Any other code, such as a deadlock or a time limit, says nothing about the attempt. */
const VERDICTS = new Set(["PT503", "PT409", "PT429", "42501", "23514", "23505"]);
const JSON_LIMIT = 1024 * 1024;
/**
 * The short names our own functions give as a detail, such as `slug:locked` or `design_settings.layout.cover:unknown-cover`. PostgreSQL's
 * own details quote the row ("Key (slug)=(...) already exists."): those are dropped here, before anything can log or answer them.
 */
const OUR_DETAIL = /^[a-z][a-z0-9_-]*(\[\d{1,3}\])?(\.[a-z][a-z0-9_-]*(\[\d{1,3}\])?)*(:[a-z][a-z-]*)?$/;
const ourDetail = (value: unknown) => (typeof value === "string" && value.length <= 120 && OUR_DETAIL.test(value) ? value : null);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export type PlatformOptions = { apiUrl: string; apiKey: string; roleKey: string; /** Only tests give another one. */ send?: Send };
export type Platform = ReturnType<typeof createPlatform>;

export function createPlatform({ apiUrl, apiKey, roleKey, send = directTo(apiUrl) }: PlatformOptions) {
  type Request = { method: string; path: string; bearer: string; limitMs: number; body?: string | Uint8Array; type?: string; headers?: Record<string, string>; most?: number };

  /** The whole answer within the limit, or null. */
  async function ask({ method, path, bearer, limitMs, body, type, headers, most = JSON_LIMIT }: Request): Promise<{ status: number; bytes: Buffer } | null> {
    if (limitMs <= 0) return null;
    try {
      const response = await send(apiUrl + path, {
        method, body, signal: AbortSignal.timeout(Math.ceil(limitMs)),
        headers: { apikey: apiKey, authorization: `Bearer ${bearer}`, ...(type ? { "content-type": type } : {}), ...headers },
      });
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body ?? []) {
        size += chunk.length;
        // Leaving the loop closes the connection. One byte too many is enough to know.
        if (size > most) return { status: response.status, bytes: Buffer.alloc(most + 1) };
        chunks.push(chunk);
      }
      return { status: response.status, bytes: Buffer.concat(chunks) };
    } catch {
      return null;
    }
  }
  const json = (bytes: Buffer): unknown => { try { return JSON.parse(bytes.toString("utf8")); } catch { return undefined; } };

  async function rpc(name: string, body: Record<string, unknown>, bearer: string, limitMs: number): Promise<Answer> {
    const answer = await ask({ method: "POST", path: `/rest/v1/rpc/${name}`, bearer, limitMs, body: JSON.stringify(body), type: "application/json" });
    if (answer === null) return LOST;
    const value = json(answer.bytes);
    if (answer.status === 200) return value === undefined ? LOST : { kind: "ok", value };
    if (isObject(value) && typeof value.code === "string" && VERDICTS.has(value.code)) {
      return { kind: "refused", code: value.code, detail: ourDetail(value.details) };
    }
    return answer.status === 401 ? { kind: "signed-out" } : LOST;
  }

  /** Storage often answers 400 and puts the real status in the body. */
  const storageStatus = (answer: { status: number; bytes: Buffer }) => {
    const value = json(answer.bytes);
    const said = answer.status === 400 && isObject(value) ? Number(value.statusCode) : NaN;
    return Number.isInteger(said) ? said : answer.status;
  };

  return {
    /** Whose token this is, asked of Auth, so that an ended session is refused. */
    async user(token: string, limitMs: number): Promise<{ kind: "ok"; uid: string } | { kind: "signed-out" } | { kind: "lost" }> {
      const answer = await ask({ method: "GET", path: "/auth/v1/user", bearer: token, limitMs });
      if (answer === null) return LOST;
      if (answer.status === 401 || answer.status === 403) return { kind: "signed-out" };
      const user = answer.status === 200 ? json(answer.bytes) : undefined;
      if (!isObject(user) || typeof user.id !== "string" || !UUID.test(user.id)) return LOST;
      return user.role === "authenticated" ? { kind: "ok", uid: user.id } : { kind: "signed-out" };
    },
    asAthlete: (token: string, name: "begin_publication", body: Record<string, unknown>, limitMs: number) => rpc(name, body, token, limitMs),
    asPublisher: (name: "commit_publication" | "publication_status" | "sweep_owners" | "sweep_list" | "sweep_report" | "sweep_mark" | "publisher_access_problems" | "begin_publication", body: Record<string, unknown>, limitMs: number) => rpc(name, body, roleKey, limitMs),

    /** The private photo, read as the athlete. `path` must have been checked. */
    async readDraftPhoto(token: string, path: string, limitMs: number): Promise<{ kind: "ok"; bytes: Buffer } | { kind: "missing" } | { kind: "lost" }> {
      const answer = await ask({ method: "GET", path: `/storage/v1/object/authenticated/${DRAFT_BUCKET}/${path}`, bearer: token, limitMs, most: MAX_PHOTO_BYTES });
      if (answer === null) return LOST;
      if (answer.status === 200) return { kind: "ok", bytes: answer.bytes };
      return storageStatus(answer) === 404 ? { kind: "missing" } : LOST;
    },
    /** Never over an existing object. "exists": a copy of this same attempt is there already, because only its record names this place. */
    async storePublishedPhoto(path: string, bytes: Buffer, type: string, limitMs: number): Promise<"stored" | "exists" | "refused" | "lost"> {
      const answer = await ask({ method: "POST", path: `/storage/v1/object/${PUBLISHED_BUCKET}/${path}`, bearer: roleKey, limitMs, body: bytes, type, headers: { "x-upsert": "false" } });
      if (answer === null) return "lost";
      if (answer.status === 200) return "stored";
      const status = storageStatus(answer);
      return status === 409 ? "exists" : status === 401 || status === 403 ? "refused" : "lost";
    },
    async deletePublishedPhoto(path: string, limitMs: number): Promise<"deleted" | "not-found" | "refused" | "lost"> {
      const answer = await ask({ method: "DELETE", path: `/storage/v1/object/${PUBLISHED_BUCKET}/${path}`, bearer: roleKey, limitMs });
      if (answer === null) return "lost";
      if (answer.status === 200) return "deleted";
      // "not-found" may also be a photo this key may not see. sweep_mark looks for itself.
      const status = storageStatus(answer);
      return status === 404 ? "not-found" : status === 401 || status === 403 ? "refused" : "lost";
    },
    /** The status and code of a plain table read with the publisher's key. Only for the check at start. */
    async tryTable(table: string, limitMs: number): Promise<{ status: number; code: string | null } | null> {
      const answer = await ask({ method: "GET", path: `/rest/v1/${table}?select=owner_user_id&limit=1`, bearer: roleKey, limitMs });
      const value = answer && json(answer.bytes);
      return answer && { status: answer.status, code: isObject(value) && typeof value.code === "string" ? value.code : null };
    },
  };
}
