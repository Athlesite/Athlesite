/** What the publisher's tests share: a local platform on real PostgreSQL 17, publisher programs in processes of their own, and athletes. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { DRAFT_BUCKET, startLocalBackend } from "../studio-lab/local-backend.mjs";
import { cleanupSetting, openPglite, openPostgres, PUBLISHED_BUCKET } from "./local-platform.mjs";

export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
let photos = 0;
/** Every photo is another one, so that one athlete's bytes can be told from every other's. */
export const photo = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`photo ${(photos += 1)} ${"x".repeat(500)}`)]);
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export async function until(what, done, ms = 15_000) {
  for (const end = Date.now() + ms; !(await done()); await sleep(20)) assert.ok(Date.now() < end, `never happened: ${what}`);
}

/** Starts `node services/publisher/main.mts <command>` with nothing of this process's environment but what node needs. */
export function program(command, env) {
  const keep = Object.fromEntries(["PATH", "Path", "SystemRoot", "TEMP", "TMP"].filter((n) => process.env[n]).map((n) => [n, process.env[n]]));
  const child = spawn(process.execPath, ["services/publisher/main.mts", command], { env: { ...keep, ...env }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const lines = [];
  let text = "";
  let errors = "";
  child.stdout.setEncoding("utf8").on("data", (part) => { text += part; const whole = text.split("\n"); text = whole.pop(); for (const line of whole) if (line.trim()) lines.push(line); });
  child.stderr.setEncoding("utf8").on("data", (part) => { errors += part; });
  const ended = new Promise((resolve) => child.on("close", (code) => resolve(code)));
  const events = () => lines.map((line) => JSON.parse(line));
  return {
    child, ended, events, output: () => lines.join("\n") + errors,
    /** At once, with no chance to tidy up: as a crash or a killed container does it. */
    kill: () => { child.kill("SIGKILL"); return ended; },
    async listening() {
      await until("the publisher listens", () => events().some((e) => e.event === "listening") || child.exitCode !== null);
      const event = events().find((e) => e.event === "listening");
      assert.ok(event, `the publisher did not start: ${lines.join("\n")}${errors}`);
      return event.url;
    },
  };
}

export async function openWorld({ postgres = true, publisher = false } = {}) {
  const database = postgres ? await openPostgres() : await openPglite();
  const backend = await startLocalBackend({ database, publisher });
  const { db } = backend;
  const running = new Set();
  const one = async (sql, parameters) => (await db.query(sql, parameters)).rows[0];

  const call = async (url, token, body, method = "POST") => {
    const response = await fetch(url, { method, headers: { apikey: backend.key, ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, json: await response.json().catch(() => null) };
  };
  const rpc = (who, name, body = {}) => call(`${backend.url}/rest/v1/rpc/${name}`, who?.token, body);
  const draftOf = (who) => one("select draft_id, revision, slug, bio, hero_photo_path from public.athlete_profile_drafts where owner_user_id = $1", [who.uid]);
  const liveOf = (who) => one("select id, revision, slug, bio, is_published, published_at, hero_photo_path from public.athlete_profiles where owner_user_id = $1", [who.uid]);
  const world = {
    backend, db, one, call, rpc, draftOf, liveOf,
    hooks: backend.hooks,
    async save(who, changes) {
      const d = await draftOf(who);
      const answer = await rpc(who, "save_profile_draft", { p_draft_id: d.draft_id, p_expected_revision: d.revision, p_changes: changes });
      assert.equal(answer.status, 200, JSON.stringify(answer.json));
    },
    /** An athlete with a private photo in the draft, unless told otherwise. */
    async athlete({ withPhoto = true, ...changes } = {}) {
      const who = await backend.addAthlete(changes);
      if (withPhoto) await world.newPhoto(who);
      return who;
    },
    async newPhoto(who) {
      who.bytes = photo();
      const path = `${who.uid}/hero/p${(photos += 1)}.png`;
      const response = await fetch(`${backend.url}/storage/v1/object/${DRAFT_BUCKET.name}/${path}`, { method: "POST", headers: { apikey: backend.key, authorization: `Bearer ${who.token}`, "content-type": "image/png" }, body: who.bytes });
      assert.equal(response.status, 200);
      await world.save(who, { hero_photo_path: path });
      return path;
    },
    async review(who) {
      const [d, l] = [await draftOf(who), await liveOf(who)];
      return { p_draft_id: d.draft_id, p_draft_revision: d.revision, p_live_id: l.id, p_live_revision: l.revision, p_hero_sha256: d.hero_photo_path ? sha(who.bytes) : null };
    },
    publish: (url, who, five) => call(`${url}/v1/publish`, who.token, five),
    check: (url, who, five) => call(`${url}/v1/check`, who.token, five),
    records: async (who) => (await db.query("select id, state, destination_path, live_revision_committed, ended_at from public.published_media where owner_user_id = $1 order by created_at", [who.uid])).rows,
    states: async (who) => (await world.records(who)).map((r) => r.state),
    /** What a visitor gets, asked as a visitor. */
    page: async (slug) => (await rpc(null, "get_published_page", { profile_slug: slug })).json,
    /** The photo a visitor gets for this path, or null. */
    async visitorPhoto(path) {
      const signed = await fetch(`${backend.url}/storage/v1/object/sign/${PUBLISHED_BUCKET}/${path}`, { method: "POST" });
      if (signed.status !== 200) return null;
      const photoAnswer = await fetch(`${backend.url}/storage/v1${(await signed.json()).signedURL}`);
      return photoAnswer.status === 200 ? Buffer.from(await photoAnswer.arrayBuffer()) : null;
    },
    copies: (who) => [...backend.publishedObjects.keys()].filter((path) => path.startsWith(who.uid)),
    expire: (who) => db.query("update public.published_media set expires_at = clock_timestamp() - interval '1 second' where owner_user_id = $1 and state = 'pending'", [who.uid]),
    setCleanup: (...setting) => db.query(cleanupSetting(...setting)),
    /**
     * THE PROMISE, looked at from outside: a page that is up shows words and a photo that belong to one reviewed draft, its photo is there
     * and is the reviewed one, there is at most one live record, and no private photo is in the public place.
     */
    async sound(who, reviewedBios) {
      const [page, live, records] = [await world.page(who.slug), await liveOf(who), await world.records(who)];
      assert.ok(records.filter((r) => r.state === "live").length <= 1);
      assert.ok(records.filter((r) => r.state === "pending").length <= 1);
      if (!live?.is_published) { assert.equal(page, null); return null; }
      assert.ok(reviewedBios.includes(page.profile.bio), `a page nobody reviewed: ${page.profile.bio}`);
      const path = page.profile.hero_photo_path;
      if (path !== null) assert.deepEqual(await world.visitorPhoto(path), who.bytes, "the reviewed photo is there");
      for (const [published, { bytes }] of backend.publishedObjects) if (published.startsWith(who.uid)) assert.ok(!backend.objects.has(published) && bytes.length > 0);
      return page;
    },
    async startPublisher(env = {}) {
      const started = program("serve", { ...backend.publisherEnv, ...env });
      running.add(started);
      return { ...started, url: await started.listening() };
    },
    async cleanup(env = {}) {
      const started = program("cleanup", { ...backend.publisherEnv, ...env });
      const code = await started.ended;
      const events = started.events();
      return { code, events, output: started.output(), report: events.find((e) => e.event === "cleanup-finished") };
    },
    clearHooks: () => { for (const name of Object.keys(backend.hooks)) delete backend.hooks[name]; },
    async close() { for (const p of running) await p.kill(); await backend.close(); },
  };
  return world;
}
