/**
 * The Studio lab's LOCAL backend: a stand-in for a Supabase project that exists only on this machine. DEVELOPMENT ONLY.
 *
 * Behind it is a real PostgreSQL 17 (PGlite, or a throwaway server: scripts/publisher/local-platform.mjs) with the 11 frozen base migrations,
 * every file of M1 and the M3 candidate applied, so every create, save, begin, unpublish, read and refusal is the real function's, under the
 * real grants and row-level security, each request in a transaction of its own, as `authenticated` with the caller's `sub`, as `anon` for a
 * visitor, or as the publisher's role for a request with its key. Publishing is switched on HERE ONLY, in a database that nothing else reaches.
 * Its last step is the real publisher program (services/publisher), which reaches this server over HTTP like any other client. Only Auth
 * (password sign-in, refresh, /user, logout), Storage and PostgREST's translation of an error to a status are imitated.
 *
 * It listens on 127.0.0.1 ONLY, answers CORS only for pages on localhost / 127.0.0.1, holds two fictional athletes
 * (A and B: confirmed, invited, attested as adults, each with a private draft) and a handful of lab controls under
 * `/__lab/` for what a browser cannot do to itself: end a session, and change a draft "from another tab".
 *
 * Nothing here contacts a network. Passwords are generated at start, written ONLY to the gitignored
 * `.studio-lab-local/identities.json`, and never printed; `local-clip.mjs` puts one on the clipboard without showing it.
 *
 * Run (from the repository root):
 *   node --import ./scripts/register-alias-resolver.mjs scripts/studio-lab/local-backend.mjs [--port 54329]
 */
import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openPglite, openPostgres, PUBLISHED_BUCKET, PUBLISHER_ROLE, switchPublishing as switchSql } from "../publisher/local-platform.mjs";
import { readConfig } from "../../services/publisher/config.mts";
import { consoleLog, noLog } from "../../services/publisher/log.mts";
import { startPublisherServer } from "../../services/publisher/server.mts";
import { BASE } from "../../db/m1/draft-fields.cases.mjs";

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const STATUS_OF = { PT409: 409, "42501": 403, "23514": 400, "23505": 409, PT503: 503, PT429: 429 };
const API_VERSION = "2024-01-01";
/** Pages that may call this server from a browser: this machine's, on any port. Nothing else is ever answered. */
const ALLOWED_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1):\d{2,5}$/;
const CORS_HEADERS = "apikey, authorization, content-type, content-profile, accept-profile, prefer, x-client-info, x-supabase-api-version, x-upsert, cache-control";

/** The draft photo bucket's settings, as the approved M1 specification gives them (section 2): private, 5 MB, JPEG, PNG and WebP. */
export const DRAFT_BUCKET = { name: "athlete-media-drafts", maxBytes: 5 * 1024 * 1024, types: ["image/jpeg", "image/png", "image/webp"] };
const DRAFT_PATH = /^([0-9a-f-]{36})\/(hero|profile)\/([A-Za-z0-9._-]+)$/;

export const LOCAL_EMAIL = /^lab-[a-d]-[0-9a-f]{12}@example\.test$/;

const ATHLETES = {
  A: { first: "Avery", last: "Lab", slug: "lab-avery", sport: "basketball", bio: "Avery's private draft bio, in the local lab." },
  B: { first: "Blake", last: "Lab", slug: "lab-blake", sport: "soccer", bio: "Blake's private draft bio, in the local lab." },
};

/**
 * @param database       from local-platform.mjs; PGlite when not given. Closed with the backend.
 * @param publisher      true: the publisher runs in this process. A URL: publish and check go to that one. false: nowhere.
 * @param publisherLog   where the publisher in this process writes
 */
export async function startLocalBackend({ port = 0, controls = true, publishing = true, database, publisher = true, publisherLog = noLog } = {}) {
  const db = database ?? await openPglite();
  const switchPublishing = (on) => db.query(switchSql(on));
  if (publishing) await switchPublishing(true);
  const columnsOf = async (table) => new Set((await db.query("select column_name from information_schema.columns where table_schema = 'public' and table_name = $1", [table])).rows.map((r) => r.column_name));
  /** The two tables an athlete may read: their own draft and their own live page. */
  const readable = { athlete_profile_drafts: await columnsOf("athlete_profile_drafts"), athlete_profiles: await columnsOf("athlete_profiles") };

  const publisherKey = `local-lab-publisher-${randomBytes(32).toString("hex")}`; // config.mts takes no other form
  const users = new Map(); // email -> { id, password }
  const access = new Map(); // access token -> user id
  const refresh = new Map(); // refresh token -> user id
  const seen = []; // method + path only: never a header, a body or a token

  /** One request of the Data API: `work(query)` in one transaction, as that athlete. */
  const asUser = (uid, work, role = "authenticated") => db.as({ role, uid }, work);
  const postgrestError = (error) => ({ status: STATUS_OF[error.code] ?? 400, body: { code: error.code ?? "XX000", message: String(error.message ?? "error"), details: error.detail ?? null, hint: null } });

  // ── The fictional athletes: A and B (invited, attested, each with a draft); C (invited, not attested, no draft); D (not invited) ──
  const identities = {};
  for (const role of ["A", "B", "C", "D"]) {
    const email = `lab-${role.toLowerCase()}-${randomBytes(6).toString("hex")}@example.test`;
    const password = randomBytes(24).toString("base64url");
    const id = randomUUID();
    identities[role] = { email, password, id };
    users.set(email, { id, password });
    await db.query("insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())", [id, email]);
    // D is never invited. C is invited but has not attested: the athlete does that, in the Studio, themselves.
    if (role !== "D") await db.query("insert into public.pilot_invites (email) values ($1)", [email]);
    if (role === "C" || role === "D") continue;
    await asUser(id, (query) => query("select public.initialize_adult_participation('v1', 'v1', 'v1')"));
    const athlete = ATHLETES[role];
    const fields = { ...BASE, slug: athlete.slug, first_name: athlete.first, last_name: athlete.last, sport: athlete.sport, bio: athlete.bio, hero_photo_path: null };
    await asUser(id, (query) => query("select public.create_profile_draft($1::jsonb)", [JSON.stringify(fields)]));
  }

  const session = (userId, email) => {
    const token = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: userId, role: "authenticated", aud: "authenticated", iss: "local-lab", exp: Math.floor(Date.now() / 1000) + 3600 })}.${randomBytes(24).toString("base64url")}`;
    const refreshToken = randomBytes(12).toString("hex");
    access.set(token, userId);
    refresh.set(refreshToken, userId);
    const now = Math.floor(Date.now() / 1000);
    return {
      access_token: token, token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: refreshToken,
      user: { id: userId, aud: "authenticated", role: "authenticated", email, email_confirmed_at: new Date().toISOString(), app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() },
    };
  };
  /** For tests: another invited adult with a draft, signed in. */
  async function addAthlete(changes = {}) {
    const [id, email] = [randomUUID(), `lab-x-${randomBytes(6).toString("hex")}@example.test`];
    const slug = `x-${randomBytes(8).toString("hex")}`;
    users.set(email, { id, password: randomBytes(24).toString("base64url") });
    await db.query("insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())", [id, email]);
    await db.query("insert into public.pilot_invites (email) values ($1)", [email]);
    await asUser(id, (query) => query("select public.initialize_adult_participation('v1', 'v1', 'v1')"));
    await asUser(id, (query) => query("select public.create_profile_draft($1::jsonb)", [JSON.stringify({ ...BASE, slug, hero_photo_path: null, ...changes })]));
    return { uid: id, email, slug: changes.slug ?? slug, token: session(id, email).access_token };
  }
  const emailOf = (uid) => [...users.entries()].find(([, u]) => u.id === uid)?.[0];
  const revoke = (uid) => {
    for (const [token, owner] of access) if (owner === uid) access.delete(token);
    for (const [token, owner] of refresh) if (owner === uid) refresh.delete(token);
  };

  const rpc = {
    participation_status: () => ["select to_jsonb(public.participation_status()) as answer", []],
    initialize_adult_participation: (b) => ["select to_jsonb(public.initialize_adult_participation($1, $2, $3)) as answer", [b.p_attestation_version, b.p_terms_version, b.p_privacy_version]],
    create_profile_draft: (b) => ["select public.create_profile_draft($1::jsonb) as answer", [JSON.stringify(b.p_fields)]],
    save_profile_draft: (b) => ["select public.save_profile_draft($1::uuid, $2::int, $3::jsonb) as answer", [b.p_draft_id, b.p_expected_revision, JSON.stringify(b.p_changes)]],
    begin_publication: (b) => ["select public.begin_publication($1::uuid, $2::int, $3::uuid, $4::int, $5::text) as answer", [b.p_draft_id, b.p_draft_revision, b.p_live_id, b.p_live_revision, b.p_hero_sha256]],
    unpublish_own_profile: () => ["select to_jsonb(public.unpublish_own_profile()) as answer", []],
    // The publisher's own. A browser may try them too, and the database refuses it: only the publisher's role may run them.
    commit_publication: (b) => ["select public.commit_publication($1::uuid, $2::uuid) as answer", [b.p_publication_id, b.p_owner]],
    publication_status: (b) => ["select public.publication_status($1::uuid, $2::uuid, $3::int, $4::uuid, $5::int, $6::text) as answer", [b.p_owner, b.p_draft_id, b.p_draft_revision, b.p_live_id, b.p_live_revision, b.p_hero_sha256]],
    sweep_owners: (b) => ["select public.sweep_owners($1::uuid, $2::int) as answer", [b.p_after, b.p_limit]],
    sweep_list: (b) => ["select public.sweep_list($1::uuid) as answer", [b.p_owner]],
    sweep_report: (b) => ["select public.sweep_report($1::uuid) as answer", [b.p_owner]],
    publisher_access_problems: () => ["select to_jsonb(public.publisher_access_problems()) as answer", []],
    sweep_mark: (b) => ["select to_jsonb(public.sweep_mark($1::uuid)) as answer", [b.p_publication_id]],
  };
  /** What a visitor may call, signed in or not. */
  const publicRpc = {
    get_published_page: (b) => ["select public.get_published_page($1) as answer", [b.profile_slug]],
    get_published_profile_by_slug: (b) => ["select coalesce(jsonb_agg(to_jsonb(g)), '[]'::jsonb) as answer from public.get_published_profile_by_slug($1) g", [b.profile_slug]],
  };

  // ── A MODEL of the draft photo bucket, not Supabase Storage ────────────────────────────────────────────────────────────
  // It states the rules the approved M1b policies are meant to have, so the app can be built and tested against them. It proves
  // nothing about the hosted service: that is gate H1-D, which has not been run. Objects live in memory and are gone when the
  // backend stops. Rules, in the order they are checked:
  //   no token -> 401; any bucket but the draft one -> 404 (there is no published bucket and no publisher here);
  //   only three operations exist: upload (POST), authenticated download (GET) and delete (DELETE). Listing, signing a download,
  //   signing an upload, a public address, file details and the plain (non-authenticated) read are refused for everyone, the
  //   owner too;
  //   a path must be {caller's uid}/{hero|profile}/{file of A-Za-z0-9._-}; another account's folder answers 404, like a missing object;
  //   an upload also needs participation_allows_retention() (the restrictive policy), JPEG/PNG/WebP, at most 5 MB, and an object
  //   that does not exist yet: nothing is ever overwritten, with or without x-upsert.
  const objects = new Map(); // path -> { bytes: Buffer, type, owner }
  const refuse = (status, message) => ({ status, body: { statusCode: String(status), error: status === 404 ? "not_found" : "Unauthorized", message } });
  // ── A MODEL of the published bucket: a separate place. No athlete or visitor can write, list, delete or read it plainly; only a
  // request with the publisher's key may store or delete there, and then storage.objects' own policies decide, in the database, as
  // that role. A visitor may ask for a link to one exactly named photo, which the real function is_publicly_referenced_media
  // decides, so a private or replaced photo never gets one.
  const publishedObjects = new Map(); // path -> { bytes, type }
  const PLAIN = `/storage/v1/object/${PUBLISHED_BUCKET}/`;
  const asPublisher = (work) => db.as({ role: PUBLISHER_ROLE }, work);
  /** As Storage does it: asks the policy first by trying the row and taking it back, then keeps the bytes, then records them itself. So
   *  a copy that was allowed can still arrive after its attempt has ended, which is what cleanup must cope with. */
  async function storePublished(path, type, raw) {
    if (!DRAFT_BUCKET.types.includes(type)) return { status: 415, body: { statusCode: "415", error: "invalid_mime_type", message: "mime type not supported" } };
    if (raw.length > DRAFT_BUCKET.maxBytes) return { status: 413, body: { statusCode: "413", error: "Payload too large", message: "The object exceeded the maximum allowed size" } };
    const duplicate = { status: 409, body: { statusCode: "409", error: "Duplicate", message: "The resource already exists" } };
    const allowed = new Error("allowed");
    try {
      await asPublisher(async (query) => {
        await query("insert into storage.objects (bucket_id, name) values ($1, $2)", [PUBLISHED_BUCKET, path]);
        throw allowed;
      });
    } catch (error) {
      if (error !== allowed) return error?.code === "23505" ? duplicate : refuse(403, "new row violates row-level security policy");
    }
    await hooks.arriving?.(path);
    try {
      await db.query("insert into storage.objects (bucket_id, name) values ($1, $2)", [PUBLISHED_BUCKET, path]);
    } catch (error) {
      if (error?.code === "23505") return duplicate;
      throw error;
    }
    publishedObjects.set(path, { bytes: Buffer.from(raw), type });
    return { status: 200, body: { Key: `${PUBLISHED_BUCKET}/${path}` } };
  }
  async function deletePublished(path) {
    const seen = await asPublisher(async (query) => {
      const { rows } = await query("select count(*)::int as n from storage.objects where bucket_id = $1 and name = $2", [PUBLISHED_BUCKET, path]);
      if (rows[0].n > 0) await query("delete from storage.objects where bucket_id = $1 and name = $2", [PUBLISHED_BUCKET, path]);
      return rows[0].n > 0;
    });
    if (!seen) return refuse(404, "Object not found");
    publishedObjects.delete(path);
    return { status: 200, body: { message: "Successfully deleted" } };
  }
  const links = new Map(); // token -> { path, until }
  const SIGNED = `/storage/v1/object/sign/${PUBLISHED_BUCKET}/`;
  async function publishedPhoto(req, url, uid) {
    const path = url.pathname.slice(SIGNED.length);
    if (req.method === "POST") {
      const allowed = await asUser(uid ?? "", async (query) => (await query("select public.is_publicly_referenced_media($1) as ok", [path])).rows[0].ok, uid ? "authenticated" : "anon");
      if (allowed !== true || !publishedObjects.has(path)) return refuse(404, "Object not found");
      const token = randomBytes(24).toString("base64url");
      links.set(token, { path, until: Date.now() + 60_000 });
      return { status: 200, body: { signedURL: `/object/sign/${PUBLISHED_BUCKET}/${path}?token=${token}` } };
    }
    const link = links.get(url.searchParams.get("token") ?? "");
    const found = link && link.path === path && Date.now() < link.until ? publishedObjects.get(path) : null;
    if (req.method !== "GET" || !found) return refuse(404, "Object not found");
    return { status: 200, binary: found.bytes, type: found.type };
  }

  // ── The publisher, and what a test or the lab may make go wrong around it ──────────────────────────────────────────────
  // The program itself has no such switches: everything goes wrong HERE, on its way to or from this server.
  /**
   * For tests. Each may wait, and one that throws loses the connection at that point:
   *   request(name, body)     something arrived and nothing was done yet
   *   answer(name, answer)    it is done, and the answer is about to leave
   *   arriving(path)          a photo copy was allowed and is not stored yet
   *   afterBegin(record), commitAnswer(n)   the answers to begin and to the nth commit of an attempt, from 0
   * `name` is a function's, or user, read-draft, store, delete.
   */
  const hooks = {};
  const commits = new Map(); // publication id -> answers so far
  /** For the NEXT publish of one account: "lose-answer" (it works, nobody hears), "stop-after-begin", or "lose-request". */
  const faults = new Map();
  /** Accounts whose publisher is dead from the moment begin has worked, and those for which it is now. */
  const stopping = new Set();
  const dead = new Set();
  let publisherUrl = typeof publisher === "string" ? publisher : null;
  async function forward(kind, authorization, text) {
    if (publisherUrl === null) return { status: 404, body: { message: "no publisher runs here" } };
    const response = await fetch(`${publisherUrl}/v1/${kind}`, { method: "POST", headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) }, body: text });
    return { status: response.status, body: await response.json() };
  }
  async function publish(uid, authorization, text) {
    const fault = faults.get(uid);
    faults.delete(uid);
    if (fault === "lose-request") return { drop: true };
    if (fault === "stop-after-begin") {
      stopping.add(uid);
      try { await forward("publish", authorization, text); } finally { stopping.delete(uid); dead.delete(uid); }
      return { drop: true };
    }
    const answer = await forward("publish", authorization, text);
    return fault === "lose-answer" ? { drop: true } : answer;
  }
  /** Runs one operation between its hooks. */
  async function observed(name, body, work) {
    try { await hooks.request?.(name, body); } catch { return { drop: true }; }
    const reply = await work();
    try { await hooks.answer?.(name, reply); } catch { return { drop: true }; }
    return reply;
  }
  async function call(fn, body, identity) {
    if (identity.role === PUBLISHER_ROLE && dead.has(body.p_owner)) return { drop: true };
    return observed(fn, body, async () => {
      const [sql, params] = rpc[fn](body);
      let answer;
      try {
        answer = await db.as(identity, async (query) => (await query(sql, params.map((p) => p ?? null))).rows[0].answer);
      } catch (error) {
        return postgrestError(error);
      }
      if (fn === "begin_publication" && stopping.delete(identity.uid)) { dead.add(identity.uid); return { drop: true }; }
      try {
        if (fn === "begin_publication") await hooks.afterBegin?.(answer);
        if (fn === "commit_publication") {
          const n = commits.get(body.p_publication_id) ?? 0;
          commits.set(body.p_publication_id, n + 1);
          await hooks.commitAnswer?.(n);
        }
      } catch { return { drop: true }; }
      return { status: 200, json: answer };
    });
  }

  async function storage(req, url, raw, uid, isPublisher) {
    if (url.pathname.startsWith(SIGNED) && (req.method === "POST" || req.method === "GET")) return publishedPhoto(req, url, uid);
    if (isPublisher && url.pathname.startsWith(PLAIN) && (req.method === "POST" || req.method === "DELETE")) {
      const path = url.pathname.slice(PLAIN.length);
      const type = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      return req.method === "POST" ? observed("store", path, () => storePublished(path, type, raw)) : observed("delete", path, () => deletePublished(path));
    }
    // The publisher's key included: it has nothing on draft photos.
    if (!uid) return refuse(401, "Invalid Compact JWS");
    const parts = url.pathname.replace(/^\/storage\/v1\/object\/?/, "").split("/").map((part) => { try { return decodeURIComponent(part); } catch { return "\0"; } });
    const method = req.method;
    // The three operations that exist, by their shapes. Everything else is refused to everyone.
    const authenticated = method === "GET" && parts[0] === "authenticated";
    const kind = method === "POST" && parts[0] !== "list" && parts[0] !== "sign" && parts[0] !== "upload" && parts[0] !== "info" && parts[0] !== "public" && parts[0] !== "authenticated" ? "upload"
      : authenticated ? "download"
      : method === "DELETE" && parts[0] !== "public" ? "delete" : null;
    if (kind === null) return refuse(403, "this operation is not available on a draft photo");
    const rest = authenticated ? parts.slice(1) : parts;
    if (rest[0] !== DRAFT_BUCKET.name) return refuse(404, "Bucket not found");
    const path = rest.slice(1).join("/");
    const m = DRAFT_PATH.exec(path);
    if (!m || rest.slice(1).some((part) => part === "." || part === ".." || part === "")) return refuse(kind === "upload" ? 403 : 404, kind === "upload" ? "new row violates row-level security policy" : "Object not found");
    const [, folder, , file] = m;
    if (file === "." || file === "..") return refuse(403, "new row violates row-level security policy");
    if (folder !== uid) return refuse(kind === "upload" ? 403 : 404, kind === "upload" ? "new row violates row-level security policy" : "Object not found");
    if (kind === "download") {
      return observed("read-draft", path, () => {
        const found = objects.get(path);
        return found ? { status: 200, binary: found.bytes, type: found.type } : refuse(404, "Object not found");
      });
    }
    if (kind === "delete") {
      if (!objects.delete(path)) return refuse(404, "Object not found");
      return { status: 200, body: { message: "Successfully deleted" } };
    }
    let eligible = false;
    try { eligible = (await asUser(uid, async (query) => (await query("select public.participation_allows_retention() as ok")).rows[0].ok)) === true; } catch { eligible = false; }
    if (!eligible) return refuse(403, "new row violates row-level security policy");
    const type = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (!DRAFT_BUCKET.types.includes(type)) return { status: 415, body: { statusCode: "415", error: "invalid_mime_type", message: "mime type not supported" } };
    if (raw.length > DRAFT_BUCKET.maxBytes) return { status: 413, body: { statusCode: "413", error: "Payload too large", message: "The object exceeded the maximum allowed size" } };
    if (objects.has(path)) return { status: 409, body: { statusCode: "409", error: "Duplicate", message: "The resource already exists" } };
    objects.set(path, { bytes: Buffer.from(raw), type, owner: uid });
    return { status: 200, body: { Key: `${DRAFT_BUCKET.name}/${path}` } };
  }

  async function handle(req, text, raw) {
    const url = new URL(req.url, "http://x");
    const bearer = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : null;
    const uid = bearer ? access.get(bearer) : null;
    const isPublisher = bearer === publisherKey;
    if (url.pathname.startsWith("/storage/v1/")) return storage(req, url, raw, uid ?? null, isPublisher);
    let body = {};
    try { body = text ? JSON.parse(text) : {}; } catch { return { status: 400, body: { message: "not JSON" } }; }

    if (url.pathname === "/auth/v1/token") {
      const grant = url.searchParams.get("grant_type");
      if (grant === "password") {
        const user = users.get(body.email);
        if (!user || user.password !== body.password) return { status: 400, body: { error_code: "invalid_credentials", msg: "Invalid login credentials" } };
        return { status: 200, body: session(user.id, body.email) };
      }
      if (grant === "refresh_token") {
        const owner = refresh.get(body.refresh_token);
        if (!owner) return { status: 400, body: { error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" } };
        refresh.delete(body.refresh_token);
        return { status: 200, body: session(owner, emailOf(owner)) };
      }
      return { status: 400, body: { error_code: "unsupported_grant_type", msg: "unsupported" } };
    }
    if (url.pathname === "/auth/v1/user") {
      return observed("user", null, () => (uid
        ? { status: 200, body: { id: uid, aud: "authenticated", role: "authenticated", email: emailOf(uid), app_metadata: {}, user_metadata: {} } }
        : { status: 403, body: { code: "bad_jwt", message: "invalid JWT" } }));
    }
    if (url.pathname === "/auth/v1/logout") {
      if (uid) revoke(uid);
      return { status: 204 };
    }

    if (controls && url.pathname.startsWith("/__lab/")) {
      const who = users.get(url.searchParams.get("email") ?? "");
      if (!who) return { status: 404, body: { message: "no such lab user" } };
      if (url.pathname === "/__lab/revoke") { revoke(who.id); return { status: 200, body: { revoked: true } }; }
      if (url.pathname === "/__lab/other-tab" && req.method === "POST") {
        const text = String(body.bio ?? "Changed from another tab.").slice(0, 400);
        await db.query("update public.athlete_profile_drafts set bio = $2, revision = revision + 1 where owner_user_id = $1", [who.id, text]);
        const { rows } = await db.query("select revision from public.athlete_profile_drafts where owner_user_id = $1", [who.id]);
        return { status: 200, body: { revision: rows[0]?.revision ?? null } };
      }
      if (url.pathname === "/__lab/state") {
        const live = (await db.query("select revision, is_published, design_settings, hero_photo_path from public.athlete_profiles where owner_user_id = $1", [who.id])).rows[0] ?? null;
        const attempts = (await db.query("select state from public.published_media where owner_user_id = $1 order by created_at", [who.id])).rows.map((r) => r.state);
        const row = (await db.query("select revision, bio, first_name, design_settings, hero_photo_path from public.athlete_profile_drafts where owner_user_id = $1", [who.id])).rows[0] ?? null;
        // For evidence: how many draft photo objects this account has in the model bucket (never their bytes).
        return { status: 200, body: row ? { ...row, live, attempts, published_objects: [...publishedObjects.keys()].filter((p) => p.startsWith(who.id)).length, photo_objects: [...objects.values()].filter((o) => o.owner === who.id).length } : null };
      }
      if (url.pathname === "/__lab/publishing" && req.method === "POST") {
        if (typeof body.on === "boolean") await switchPublishing(body.on);
        if (["lose-answer", "stop-after-begin", "lose-request"].includes(body.next)) faults.set(who.id, body.next);
        return { status: 200, body: { ok: true } };
      }
      return { status: 404, body: { message: "unknown lab control" } };
    }

    const fn = /^\/rest\/v1\/rpc\/(\w+)$/.exec(url.pathname)?.[1];
    // A visitor: no token at all, or a signed-in one. A token that is not valid is refused below, as the Data API does.
    if (fn && req.method === "POST" && Object.hasOwn(publicRpc, fn) && (uid || !bearer)) {
      const [sql, params] = publicRpc[fn](body);
      try {
        return { status: 200, json: await asUser(uid ?? "", async (query) => (await query(sql, params)).rows[0].answer, uid ? "authenticated" : "anon") };
      } catch (error) {
        return postgrestError(error);
      }
    }
    // The publisher's own address, so that a page needs to know one server only. The program behind it is another one.
    if (url.pathname === "/__publisher/publish" && req.method === "POST") return publish(uid, req.headers.authorization, text);
    if (url.pathname === "/__publisher/check" && req.method === "POST") return forward("check", req.headers.authorization, text);

    if (!uid && !isPublisher) return { status: 401, body: { code: "PGRST301", message: "JWSError JWSInvalidSignature", details: null, hint: null } };
    const identity = isPublisher ? { role: PUBLISHER_ROLE } : { role: "authenticated", uid };

    if (fn && req.method === "POST" && Object.hasOwn(rpc, fn)) return call(fn, body, identity);
    const table = /^\/rest\/v1\/(\w+)$/.exec(url.pathname)?.[1];
    if (isPublisher && table && req.method === "GET") {
      // Whatever it asks for, the database is asked, as this role.
      try {
        return { status: 200, body: await db.as(identity, async (query) => (await query(`select 1 as found from public.${table} limit 1`)).rows) };
      } catch (error) {
        return postgrestError(error);
      }
    }
    if (table && Object.hasOwn(readable, table) && req.method === "GET") {
      const columns = readable[table];
      const wanted = (url.searchParams.get("select") ?? "").split(",").map((c) => c.trim());
      if (wanted.length === 0 || wanted.some((c) => !columns.has(c))) return { status: 400, body: { code: "42703", message: "unknown column", details: null, hint: null } };
      const owner = /^eq\.(.+)$/.exec(url.searchParams.get("owner_user_id") ?? "")?.[1];
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 100) || 100, 100);
      try {
        const rows = await asUser(uid, async (query) => (await query(`select ${wanted.map((c) => `"${c}"`).join(", ")} from public.${table} ${owner ? "where owner_user_id = $1" : ""} limit ${limit}`, owner ? [owner] : [])).rows);
        return { status: 200, body: rows };
      } catch (error) {
        return postgrestError(error);
      }
    }
    return { status: 404, body: { message: "not found" } };
  }

  const server = createServer((req, res) => {
    const origin = req.headers.origin;
    const allowed = typeof origin === "string" && ALLOWED_ORIGIN.test(origin);
    const cors = allowed ? { "access-control-allow-origin": origin, vary: "Origin", "access-control-expose-headers": "x-supabase-api-version" } : {};
    // A browser page from anywhere else is not answered at all.
    if (typeof origin === "string" && !allowed) { res.writeHead(403); return void res.end(); }
    if (req.method === "OPTIONS") {
      res.writeHead(204, { ...cors, "access-control-allow-methods": "GET, POST, DELETE, OPTIONS", "access-control-allow-headers": CORS_HEADERS, "access-control-max-age": "600" });
      return void res.end();
    }
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      const text = raw.toString("utf8");
      seen.push({ method: req.method, path: req.url.split("?")[0] });
      void (async () => {
        const reply = await handle(req, text, raw).catch(() => ({ drop: true })); // a fault of this server, or it is closing
        if (reply.drop) return void req.socket.destroy(); // an answer lost on the way: the browser sees a failed request
        if (reply.binary) {
          res.writeHead(reply.status ?? 200, { ...cors, "x-supabase-api-version": API_VERSION, "content-type": reply.type, "content-length": reply.binary.length, "cache-control": "private, no-store" });
          return void res.end(reply.binary);
        }
        const payload = reply.json !== undefined ? JSON.stringify(reply.json) : reply.body === undefined ? "" : JSON.stringify(reply.body);
        res.writeHead(reply.status ?? 200, { ...cors, "x-supabase-api-version": API_VERSION, ...(payload ? { "content-type": "application/json" } : {}) });
        res.end(payload);
      })();
    });
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const actual = server.address().port;
  const url = `http://127.0.0.1:${actual}`;
  const key = "local-lab-publishable-" + randomBytes(8).toString("hex");
  /** What the publisher program needs to know, as its own settings. Holds its secret, which is worth nothing outside this process. */
  const publisherEnv = { PUBLISHER_API_URL: url, PUBLISHER_API_KEY: key, PUBLISHER_ROLE_KEY: publisherKey };
  const inside = publisher === true ? await startPublisherServer(readConfig(publisherEnv), publisherLog) : null;
  if (inside) publisherUrl = inside.url;
  return {
    url,
    port: actual,
    key,
    publisherEnv,
    /** Another publisher program from now on. */
    usePublisher(other) { publisherUrl = other; },
    switchPublishing,
    /** For tests: a session without the sign-in screen, and an athlete more. */
    signIn: (role) => session(identities[role].id, identities[role].email).access_token,
    addAthlete,
    identities,
    seen,
    db,
    /** The model of the draft photo bucket (path -> { bytes, type, owner }). For tests; nothing outside this process can read it. */
    objects,
    /** The model of the published bucket, and what tests may make go wrong around the publisher. */
    publishedObjects,
    hooks,
    close: async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(() => resolve())); await inside?.close(); await db.close(); },
  };
}

// ── Command line ────────────────────────────────────────────────────────────
if (process.argv[1]?.endsWith("local-backend.mjs")) {
  const at = process.argv.indexOf("--port");
  const port = at > 0 ? Number(process.argv[at + 1]) : 54329;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) { console.error("--port must be a number from 1024 to 65535"); process.exit(2); }
  // --postgres: a throwaway server (scripts/postgres-container.mjs) instead of PGlite.
  // --publisher <port>: the publisher is a program of its own on that port; publisher.env below has its settings.
  const separate = process.argv.indexOf("--publisher") > 0 ? Number(process.argv[process.argv.indexOf("--publisher") + 1]) : null;
  if (separate !== null && (!Number.isInteger(separate) || separate < 1024 || separate > 65535)) { console.error("--publisher must be a port from 1024 to 65535"); process.exit(2); }
  const backend = await startLocalBackend({
    port, publisherLog: consoleLog,
    ...(process.argv.includes("--postgres") ? { database: await openPostgres() } : {}),
    ...(separate === null ? {} : { publisher: `http://127.0.0.1:${separate}` }),
  });
  const dir = join(process.cwd(), ".studio-lab-local");
  mkdirSync(dir, { recursive: true });
  // The page reads only settings.json (an address and a key that is not a secret). The passwords are in the other file,
  // for the founder's own sign-in, and nowhere else.
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ mode: "local", url: backend.url, publishableKey: backend.key }, null, 1) + "\n");
  writeFileSync(join(dir, "identities.json"), JSON.stringify({ A: backend.identities.A, B: backend.identities.B, C: backend.identities.C, D: backend.identities.D }, null, 1) + "\n", { mode: 0o600 });
  writeFileSync(join(dir, "publisher.env"), Object.entries({ ...backend.publisherEnv, PUBLISHER_PORT: separate ?? 0 }).map(([name, value]) => `${name}=${value}\n`).join(""), { mode: 0o600 });
  console.log(`Studio lab local backend on ${backend.url} (127.0.0.1 only).`);
  console.log(`Accounts: A ${backend.identities.A.email} and B ${backend.identities.B.email} (invited, attested, each with a draft); C ${backend.identities.C.email} (invited, not attested, no draft); D ${backend.identities.D.email} (not invited). Passwords are not shown: node scripts/studio-lab/local-clip.mjs <A|B|C|D> password`);
  console.log("Stop with Ctrl+C. Nothing here reaches a network.");
}
