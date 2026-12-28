/** The publisher's parts that need no database: its settings, what it makes of answers, and what it refuses to act on. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { connect } from "node:net";
import { itemsOf, runCleanup } from "../../services/publisher/cleanup.mts";
import { readConfig } from "../../services/publisher/config.mts";
import { directTo } from "../../services/publisher/direct.mts";
import { noLog } from "../../services/publisher/log.mts";
import { draftKind, MAX_PHOTO_BYTES, photoProblem, publishedKind } from "../../services/publisher/photo.mts";
import { createPlatform } from "../../services/publisher/platform.mts";
import { attemptOf, createPublisher, reviewOf } from "../../services/publisher/publish.mts";
import { startPublisherServer } from "../../services/publisher/server.mts";

const [UID, OTHER, ID] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
const HEX = "a1".repeat(16);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("picture")]);
const SHA = createHash("sha256").update(PNG).digest("hex");
const REVIEW = { p_draft_id: ID, p_draft_revision: 3, p_live_id: ID, p_live_revision: 2, p_hero_sha256: SHA };
const SOURCE = `${UID}/hero/mine.png`;
const PLACE = `${UID}/hero/${HEX}.png`;
const record = (changes = {}) => ({ publication_id: ID, source_path: SOURCE, sha256: SHA, destination_path: PLACE, expires_at: new Date(Date.now() + 600_000).toISOString(), ...changes });
const jwt = (role) => ["e30", Buffer.from(JSON.stringify({ role })).toString("base64url"), "x".repeat(40)].join(".");

describe("settings", () => {
  const good = { PUBLISHER_API_URL: "http://127.0.0.1:54329", PUBLISHER_API_KEY: `local-lab-publishable-${"b2".repeat(8)}`, PUBLISHER_ROLE_KEY: `local-lab-publisher-${"a1".repeat(32)}` };
  test("complete ones are taken, and cleanup only reports unless told otherwise", () => {
    assert.deepEqual(readConfig(good), { apiUrl: good.PUBLISHER_API_URL, apiKey: good.PUBLISHER_API_KEY, roleKey: good.PUBLISHER_ROLE_KEY, port: 0, allowedOrigins: [], cleanup: "report" });
    assert.equal(readConfig({ ...good, PUBLISHER_CLEANUP: "delete" }).cleanup, "delete");
  });
  test("only this computer: no hosted project, no other name for it, nothing hidden in the address", () => {
    for (const url of ["https://abc.supabase.co", "http://127.0.0.1.evil.test:80", "http://localhost:54329", "https://127.0.0.1:54329", "http://127.0.0.1:54329/x", "http://user@127.0.0.1:54329", "http://0.0.0.0:54329", ""]) {
      assert.throws(() => readConfig({ ...good, PUBLISHER_API_URL: url }), /PUBLISHER_API_URL/, url);
    }
  });
  // F3 of the review. Only the local platform's own keys are taken, so a form nobody thought of is refused as well.
  test("no key of any other form, whatever role it names, and an error never repeats it", () => {
    const [role, pub] = [good.PUBLISHER_ROLE_KEY, good.PUBLISHER_API_KEY];
    const bad = [
      jwt("service_role"), jwt("authenticated"), jwt("postgres"), jwt("athlesite_publisher"), jwt("anon"), `a.${"x".repeat(40)}.b`,
      "sb_secret_" + "x".repeat(40), "sb_publishable_" + "x".repeat(40), "sbp_" + "a".repeat(40), "Z".repeat(64), "a1".repeat(32), "a".repeat(20), "postgresql://x:y@127.0.0.1/z",
      role.toUpperCase(), role + "0", role.slice(0, -1), `${role}\n${jwt("service_role")}`, `${jwt("service_role")} ${role}`, "",
    ];
    for (const key of [...bad, pub]) assert.throws(() => readConfig({ ...good, PUBLISHER_ROLE_KEY: key }), (error) => /PUBLISHER_ROLE_KEY/.test(error.message) && (key === "" || !error.message.includes(key)), key);
    for (const key of [...bad, role]) assert.throws(() => readConfig({ ...good, PUBLISHER_API_KEY: key }), (error) => /PUBLISHER_API_KEY/.test(error.message) && (key === "" || !error.message.includes(key)), key);
  });
  // F1 of the review.
  test("it does not start while Node is set to use a proxy, however that is said. The word off is not on", () => {
    for (const env of [{ NODE_USE_ENV_PROXY: "1" }, { NODE_USE_ENV_PROXY: "true" }, { NODE_OPTIONS: "--use-env-proxy" }, { NODE_OPTIONS: "--max-old-space-size=99 --use_env_proxy" }]) assert.throws(() => readConfig({ ...good, ...env }), /proxy/, JSON.stringify(env));
    assert.throws(() => readConfig(good, ["--import", "./x.mjs", "--use-env-proxy"]), /proxy/);
    readConfig({ ...good, NODE_USE_ENV_PROXY: "0", NODE_OPTIONS: "--no-use-env-proxy" }, ["--no-warnings"]);
  });
  test("ports, origins and the cleanup word", () => {
    for (const change of [{ PUBLISHER_PORT: "80" }, { PUBLISHER_PORT: "x" }, { PUBLISHER_ALLOWED_ORIGINS: "*" }, { PUBLISHER_ALLOWED_ORIGINS: "http://a.test/path" }, { PUBLISHER_CLEANUP: "yes" }]) assert.throws(() => readConfig({ ...good, ...change }));
    assert.deepEqual(readConfig({ ...good, PUBLISHER_ALLOWED_ORIGINS: "http://127.0.0.1:3000, http://localhost:3000" }).allowedOrigins, ["http://127.0.0.1:3000", "http://localhost:3000"]);
  });
});

describe("what it will act on", () => {
  test("paths: this athlete's own, in the one shape each place has", () => {
    assert.deepEqual([publishedKind(PLACE, UID), draftKind(SOURCE, UID)], ["png", "png"]);
    for (const path of [PLACE.replace(UID, OTHER), `${UID}/profile/${HEX}.png`, `${UID}/hero/${HEX}.svg`, `${UID}/hero/../${HEX}.png`, `${PLACE}/x`, `${PLACE}\n`, "", null]) assert.equal(publishedKind(path, UID), null, String(path));
    for (const path of [SOURCE.replace(UID, OTHER), `${UID}/hero/../x.png`, `${UID}/hero/a/b.png`, `${UID}/hero/a%2f.png`, `${UID}/hero/a%2e%2e.png`, `${UID}/hero/..`, `${UID}/hero/.`, `${UID}/hero/a\\b.png`, `${UID}/hero/a.png?x`, `${UID}/hero/a.png\n`, `${UID}/hero/a.gif`, null]) assert.equal(draftKind(path, UID), null, String(path));
    // F6 of the review: names a draft may carry. Two dots inside one name lead nowhere. The database's own rule: publisher-postgres.test.mjs.
    for (const name of ["my..photo.png", "..png", ".png", "...png", "-.png", "a.jpg.png"]) assert.equal(draftKind(`${UID}/hero/${name}`, UID), "png", name);
  });
  test("bytes: a picture of that kind, not too large, and the reviewed one", () => {
    assert.equal(photoProblem(PNG, "png", SHA), null);
    assert.equal(photoProblem(PNG, "jpg", SHA), "photo-unreadable");
    assert.equal(photoProblem(Buffer.alloc(0), "png", SHA), "photo-unreadable");
    assert.equal(photoProblem(Buffer.concat([PNG, Buffer.alloc(MAX_PHOTO_BYTES)]), "png", SHA), "photo-unreadable");
    assert.equal(photoProblem(Buffer.concat([PNG, Buffer.from("!")]), "png", SHA), "photo-changed");
  });
  test("a recorded attempt: every part must belong to this athlete and this review", () => {
    assert.equal(attemptOf(record(), UID, REVIEW).photo.destination, PLACE);
    assert.equal(attemptOf(record({ source_path: null, sha256: null, destination_path: null }), UID, { ...REVIEW, p_hero_sha256: null }).photo, null);
    const wrong = [{ sha256: "0".repeat(64) }, { source_path: SOURCE.replace(UID, OTHER) }, { destination_path: PLACE.replace(UID, OTHER) }, { destination_path: PLACE.replace("png", "jpg") }, { destination_path: null }, { sha256: null }, { publication_id: "x" }, { expires_at: "soon" }, { expires_at: null }];
    for (const change of wrong) assert.equal(attemptOf(record(change), UID, REVIEW), null, JSON.stringify(change));
    for (const value of [null, [], "x", {}]) assert.equal(attemptOf(value, UID, REVIEW), null);
  });
  test("a request: five values, no more and no fewer", () => {
    assert.deepEqual(reviewOf(REVIEW), REVIEW);
    for (const body of [{ ...REVIEW, p_owner: UID }, { ...REVIEW, p_draft_revision: 2 ** 31 }, { ...REVIEW, p_live_id: ID.toUpperCase() + "x" }, { ...REVIEW, p_hero_sha256: 5 }, null, []]) assert.equal(reviewOf(body), null);
  });
  test("a cleanup list: one entry that is not understood, and none is acted on. A missing reason is not 'may go'", () => {
    const item = { publication_id: ID, destination_path: PLACE, state: "retired", present: true, kept: null };
    assert.equal(itemsOf([item], UID).length, 1);
    const { kept: _, ...without } = item;
    void _;
    for (const bad of [without, { ...item, kept: undefined }, { ...item, kept: false }, { ...item, kept: "" }, { ...item, state: "live" }, { ...item, state: "pending" }, { ...item, present: "yes" }, { ...item, destination_path: PLACE.replace(UID, OTHER) }, { ...item, destination_path: "x" }]) {
      assert.equal(itemsOf([item, bad], UID), null, JSON.stringify(bad));
    }
    assert.equal(itemsOf(null, UID), null);
  });
});

/** A platform whose every answer is given. What was asked is kept. */
function fake(answers) {
  const asked = [];
  const next = (name, value) => { asked.push(name); const answer = answers[name]; return Promise.resolve(typeof answer === "function" ? answer(asked.filter((n) => n === name).length, value) : answer); };
  return {
    asked,
    platform: {
      user: () => next("user"), asAthlete: (_t, name, body) => next(name, body), asPublisher: (name, body) => next(name, body),
      readDraftPhoto: () => next("read"), storePublishedPhoto: (path, bytes) => next("store", { path, bytes }), deletePublishedPhoto: (path) => next("delete", path),
    },
  };
}
const ok = (value) => ({ kind: "ok", value });
const LOST = { kind: "lost" };

describe("the order of things", () => {
  const answers = (changes) => ({ user: { kind: "ok", uid: UID }, publication_status: ok({ status: "unknown" }), begin_publication: ok(record()), read: { kind: "ok", bytes: PNG }, store: "stored", commit_publication: ok({ still_published: true }), ...changes });
  const run = async (changes, options = {}) => { const f = fake(answers(changes)); const reply = await createPublisher({ platform: f.platform, log: noLog, ...options }).publish("token", REVIEW); return { reply, asked: f.asked }; };

  test("a commit that says yes is not success while the database does not say committed", async () => {
    const { reply, asked } = await run({});
    assert.deepEqual(reply.body, { outcome: "unknown" });
    assert.deepEqual(asked, ["user", "publication_status", "begin_publication", "read", "store", "commit_publication", "publication_status"]);
  });
  test("when it cannot ask what is known already, it begins nothing", async () => {
    for (const status of [LOST, ok(null), ok({ status: "new-word" }), ok({ status: "committed" }), ok({ status: "pending", publication_id: ID })]) {
      const { reply, asked } = await run({ publication_status: status });
      assert.deepEqual([reply.body, asked.includes("begin_publication"), asked.includes("commit_publication")], [{ outcome: "unknown" }, false, false], JSON.stringify(status));
    }
  });
  test("an attempt that names another athlete's place is neither copied nor committed", async () => {
    const { reply, asked } = await run({ begin_publication: ok(record({ destination_path: PLACE.replace(UID, OTHER) })) });
    assert.deepEqual([reply.body, asked.at(-1)], [{ outcome: "unknown" }, "begin_publication"]);
  });
  test("no copy starts once the attempt has expired", async () => {
    let limit;
    const f = fake(answers({ begin_publication: ok(record({ expires_at: new Date(Date.now() - 1).toISOString() })) }));
    f.platform.storePublishedPhoto = async (_p, _b, _t, limitMs) => { limit = limitMs; return "lost"; };
    await createPublisher({ platform: f.platform, log: noLog }).publish("token", REVIEW);
    assert.ok(limit <= 0, "and platform.mts asks nothing when no time is left");
    let sent = 0;
    const platform = createPlatform({ apiUrl: "http://127.0.0.1:1", apiKey: "a", roleKey: "b", send: async () => { sent += 1; return new Response("{}"); } });
    assert.deepEqual([await platform.storePublishedPhoto(PLACE, PNG, "image/png", 0), sent], ["lost", 0]);
  });
  test("a commit is asked at most twice, and always with the same id", async () => {
    const ids = [];
    const { asked } = await run({ commit_publication: (_n, body) => { ids.push(body.p_publication_id); return LOST; } });
    assert.deepEqual([ids, asked.filter((n) => n === "begin_publication").length], [[ID, ID], 1]);
  });
  test("the same press twice at once is one piece of work, and another athlete's never is", async () => {
    let who = UID;
    const f = fake(answers({ user: () => ({ kind: "ok", uid: who }) }));
    const p = createPublisher({ platform: f.platform, log: noLog });
    await Promise.all([p.publish("a", REVIEW), p.publish("a", REVIEW)]);
    assert.equal(f.asked.filter((n) => n === "begin_publication").length, 1);
    who = OTHER;
    const first = p.publish("b", REVIEW);
    who = UID;
    await Promise.all([first, p.publish("a", REVIEW)]);
    assert.equal(f.asked.filter((n) => n === "begin_publication").length, 3);
  });
  test("cleanup asks for no deletion of an entry with a reason, nor of any when only reporting", async () => {
    const list = ok([{ publication_id: ID, destination_path: PLACE, state: "retired", present: true, kept: "retention" }, { publication_id: ID, destination_path: PLACE, state: "retired", present: true, kept: null }]);
    const given = { sweep_owners: ok([UID]), sweep_list: list, sweep_report: list, sweep_mark: ok("absent"), delete: "deleted" };
    const [report, real] = [fake(given), fake(given)];
    assert.equal((await runCleanup({ platform: report.platform, mode: "report", log: noLog })).wouldDelete, 1);
    assert.deepEqual(report.asked, ["sweep_owners", "sweep_report"], "nothing that could change anything is even called");
    assert.equal((await runCleanup({ platform: real.platform, mode: "delete", log: noLog })).deleted, 1);
    assert.equal(real.asked.filter((n) => n === "delete").length, 1);
  });
  // F7 of the review.
  test("a deletion that was not allowed, or whose answer nobody heard, closes nothing in that run", async () => {
    const list = ok([{ publication_id: ID, destination_path: PLACE, state: "retired", present: true, kept: null }]);
    for (const said of ["refused", "lost"]) {
      const f = fake({ sweep_owners: ok([UID]), sweep_list: list, sweep_mark: ok("purged"), delete: said });
      const run = await runCleanup({ platform: f.platform, mode: "delete", log: noLog });
      assert.deepEqual([run.deleted, run.purged, run.unsettled, f.asked.includes("sweep_mark")], [0, 0, 1, false], said);
    }
    // And when the database looked: still there, or it could not tell. Neither is a deletion.
    for (const mark of [ok("present"), ok("off"), ok(null), LOST, { kind: "refused", code: "42501", detail: null }]) {
      const f = fake({ sweep_owners: ok([UID]), sweep_list: list, sweep_mark: mark, delete: "deleted" });
      const run = await runCleanup({ platform: f.platform, mode: "delete", log: noLog });
      assert.deepEqual([run.deleted, run.purged, run.unsettled], [0, 0, 1], JSON.stringify(mark));
    }
  });
  // F4 of the review.
  test("a begin that was refused is never a refusal of the review, and only the database's word is", async () => {
    for (const [code, detail] of [["PT503", null], ["42501", null], ["23505", null], ["PT429", null], ["23514", "slug:locked"]]) {
      const { reply } = await run({ begin_publication: { kind: "refused", code, detail } });
      assert.deepEqual([reply.status, reply.body], [202, { outcome: "unknown", code, detail }], code);
    }
    assert.deepEqual((await run({ begin_publication: { kind: "signed-out" } })).reply.body, { outcome: "unknown", code: "SIGN_IN", detail: null });
    assert.deepEqual((await run({ user: { kind: "signed-out" } })).reply, { status: 401, body: { outcome: "unknown", code: "SIGN_IN", detail: null } });
    const final = await run({ begin_publication: { kind: "refused", code: "PT503", detail: null }, publication_status: (n) => ok(n === 1 ? { status: "unknown" } : { status: "refused", reason: "live" }) });
    assert.deepEqual(final.reply.body, { outcome: "refused", code: "PT409", detail: "live" });
  });
  // F10 of the review.
  test("one account holds a few places and not all, a lookup holds none of them, and every place is given back", async () => {
    let open;
    const held = new Promise((resolve) => { open = resolve; });
    let who = UID;
    const f = fake(answers({ user: () => ({ kind: "ok", uid: who }), publication_status: () => held.then(() => ok({ status: "unknown" })) }));
    const p = createPublisher({ platform: f.platform, log: noLog });
    const mine = Array.from({ length: 9 }, () => p.check("a", REVIEW));
    await new Promise((resolve) => setTimeout(resolve, 20));
    who = OTHER;
    const other = p.check("b", REVIEW);
    await new Promise((resolve) => setTimeout(resolve, 20));
    open();
    const statuses = (await Promise.all(mine)).map((r) => r.status);
    assert.deepEqual(statuses, [202, 202, 202, 202, 503, 503, 503, 503, 503]);
    assert.equal((await other).status, 202, "another athlete was served meanwhile");
    who = UID;
    assert.equal((await p.check("a", REVIEW)).status, 202);

    let answer;
    const slow = new Promise((resolve) => { answer = resolve; });
    const g = fake(answers({ user: () => slow }));
    const q = createPublisher({ platform: g.platform, log: noLog });
    const many = Array.from({ length: 40 }, () => q.check("x", REVIEW));
    assert.equal((await many.at(-1)).status, 503);
    answer({ kind: "signed-out" });
    const all = (await Promise.all(many)).map((r) => r.status);
    assert.deepEqual([all.filter((s) => s === 401).length, all.filter((s) => s === 503).length, g.asked.length], [32, 8, 32]);
    assert.equal((await q.check("x", REVIEW)).status, 401);
  });
});

describe("answers from the platform", () => {
  const with1 = (status, body) => createPlatform({ apiUrl: "http://127.0.0.1:1", apiKey: "public", roleKey: "secret", send: async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }) });
  test("only a verdict this file knows is a refusal. Everything else is lost", async () => {
    const ask = (status, body) => with1(status, body).asPublisher("commit_publication", {}, 1000);
    assert.deepEqual(await ask(409, { code: "PT409", details: "live" }), { kind: "refused", code: "PT409", detail: "live" });
    for (const [status, body] of [[500, { code: "40P01" }], [500, { code: "57014" }], [400, { code: "55P03" }], [504, { code: "PGRST003" }], [503, "<html>"], [502, {}], [200, "not json"], [409, {}], [302, {}]]) {
      assert.deepEqual(await ask(status, body), LOST, `${status} ${JSON.stringify(body)}`);
    }
  });
  // F5 of the review: PostgreSQL's own words quote the row.
  test("a detail is kept only when it is one of our own short names", async () => {
    const detail = async (details) => (await with1(409, { code: "23505", details }).asPublisher("commit_publication", {}, 1000)).detail;
    for (const ours of ["draft", "photo-missing", "slug:locked", "first_name:required", "highlight_links[0].url:insecure-url", "design_settings.layout.cover:unknown-cover"]) assert.equal(await detail(ours), ours);
    for (const text of ["Key (slug)=(avery-private) already exists.", "Failing row contains (1, avery).", "avery@example.test", "slug:locked avery private", "Avery", "a".repeat(200), "", 7, null, { a: 1 }]) assert.equal(await detail(text), null, String(text));
  });
  test("Storage's real status is read from the body of a 400", async () => {
    const store = (status, body) => with1(status, body).storePublishedPhoto(PLACE, PNG, "image/png", 1000);
    assert.equal(await store(400, { statusCode: "409", error: "Duplicate" }), "exists");
    assert.equal(await store(400, { statusCode: "403" }), "refused");
    assert.equal(await store(400, {}), "lost");
    assert.equal(await store(500, {}), "lost");
    assert.equal(await with1(400, { statusCode: "404" }).deletePublishedPhoto(PLACE, 1000), "not-found");
    assert.equal(await with1(400, { statusCode: "403" }).deletePublishedPhoto(PLACE, 1000), "refused");
    assert.equal(await with1(500, {}).deletePublishedPhoto(PLACE, 1000), "lost");
  });
  test("a photo that is too large is not read to its end, and a slow answer is given up", async () => {
    const big = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1024 * 1024)); } }); // never ends
    const platform = createPlatform({ apiUrl: "http://127.0.0.1:1", apiKey: "a", roleKey: "b", send: async () => new Response(big) });
    const { bytes } = await platform.readDraftPhoto("t", SOURCE, 5000);
    assert.ok(bytes.length > MAX_PHOTO_BYTES);
    const slow = createServer(() => undefined);
    await new Promise((resolve) => slow.listen(0, "127.0.0.1", resolve));
    const waiting = createPlatform({ apiUrl: `http://127.0.0.1:${slow.address().port}`, apiKey: "a", roleKey: "b" });
    assert.deepEqual(await waiting.user("t", 100), LOST);
    slow.closeAllConnections();
    slow.close();
  });
  test("each request carries one identity: the athlete's or the publisher's", async () => {
    const seen = [];
    const platform = createPlatform({ apiUrl: "http://127.0.0.1:1", apiKey: "public", roleKey: "secret", send: async (url, { headers }) => { seen.push([new URL(url).pathname.split("/").slice(1, 5).join("/"), headers.authorization]); return new Response("{}"); } });
    await platform.user("athlete", 1000);
    await platform.asAthlete("athlete", "begin_publication", {}, 1000);
    await platform.readDraftPhoto("athlete", SOURCE, 1000);
    await platform.asPublisher("commit_publication", {}, 1000);
    await platform.storePublishedPhoto(PLACE, PNG, "image/png", 1000);
    await platform.deletePublishedPhoto(PLACE, 1000);
    assert.deepEqual(seen.map(([, who]) => who), [...Array(3).fill("Bearer athlete"), ...Array(3).fill("Bearer secret")]);
  });
});

test("over HTTP: two questions, pages that are listed, and nothing else", async () => {
  const server = await startPublisherServer({ apiUrl: "http://127.0.0.1:1", apiKey: "a", roleKey: "b", port: 0, allowedOrigins: ["http://127.0.0.1:3000"], cleanup: "report" }, noLog);
  const ask = (path, options) => fetch(server.url + path, options);
  const post = (path, headers = {}, body = JSON.stringify(REVIEW)) => ask(path, { method: "POST", headers, body });
  assert.equal((await ask("/healthz")).status, 200);
  assert.equal((await ask("/v1/publish")).status, 405);
  for (const path of ["/", "/v1/cleanup", "/v1/publish/x", "/v1/publish?x=1"]) assert.equal((await post(path)).status, 404, path);
  assert.equal((await post("/v1/publish", { origin: "http://evil.test" })).status, 403);
  const listed = await post("/v1/publish", { origin: "http://127.0.0.1:3000" });
  assert.deepEqual([listed.status, listed.headers.get("access-control-allow-origin"), listed.headers.get("cache-control")], [401, "http://127.0.0.1:3000", "no-store"]);
  assert.equal((await post("/v1/check", { authorization: "Bearer t" }, "x".repeat(5000))).status, 400);
  // Nothing answers at the platform's address.
  const lost = await post("/v1/publish", { authorization: "Bearer t" });
  assert.deepEqual([lost.status, await lost.json()], [202, { outcome: "unknown" }]);
  await server.close();
});

// F1 of the review.
describe("the way out leads to the platform and nowhere else", () => {
  const listen = async (handler) => { const server = createServer(handler); await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); return { server, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } }; };

  test("another address is refused before anything is sent, also one that only looks alike", async () => {
    let reached = 0;
    const [home, other] = await Promise.all([listen((_q, r) => r.end("{}")), listen((_q, r) => { reached += 1; r.end("{}"); })]);
    const send = directTo(home.url);
    const init = () => ({ method: "GET", headers: { authorization: "Bearer secret" }, signal: AbortSignal.timeout(2000) });
    assert.equal((await send(`${home.url}/x`, init())).status, 200);
    for (const url of [`${other.url}/x`, `${home.url}@127.0.0.1:${new URL(other.url).port}/x`, `${home.url}0/x`, home.url, "https://127.0.0.1/x", "/x"]) await assert.rejects(send(url, init()), /not this platform/, url);
    for (const url of ["https://127.0.0.1:1", "http://localhost:1", "http://a.test:1", `${home.url}/`]) assert.throws(() => directTo(url), url);
    assert.equal(reached, 0);
    home.close(); other.close();
  });

  test("a redirect is not followed, with the key or without it", async () => {
    let reached = 0;
    const other = await listen((_q, r) => { reached += 1; r.end("{}"); });
    const home = await listen((_q, r) => r.writeHead(307, { location: `${other.url}/taken` }).end("{}"));
    const platform = createPlatform({ apiUrl: home.url, apiKey: "a", roleKey: "b" });
    assert.deepEqual(await platform.asPublisher("commit_publication", {}, 2000), LOST);
    assert.equal(await platform.storePublishedPhoto(PLACE, PNG, "image/png", 2000), "lost");
    assert.equal(await platform.deletePublishedPhoto(PLACE, 2000), "lost");
    assert.equal(reached, 0);
    home.close(); other.close();
  });

  test("bytes arrive whole and as they were, both ways", async () => {
    const bytes = createHash("sha512").update("x").digest();
    const large = Buffer.concat(Array(40_000).fill(bytes));
    const home = await listen(async (q, r) => { const parts = []; for await (const part of q) parts.push(part); r.end(Buffer.concat(parts)); });
    const answer = await directTo(home.url)(`${home.url}/x`, { method: "POST", headers: {}, body: large, signal: AbortSignal.timeout(5000) });
    const back = [];
    for await (const part of answer.body) back.push(part);
    assert.ok(Buffer.concat(back).equals(large));
    home.close();
  });
});

// F10 of the review.
test("requests that never finish, or show no token, do not keep an athlete out", async () => {
  const platform = createServer((_q, r) => r.writeHead(401).end("{}"));
  await new Promise((resolve) => platform.listen(0, "127.0.0.1", resolve));
  const server = await startPublisherServer({ apiUrl: `http://127.0.0.1:${platform.address().port}`, apiKey: "a", roleKey: "b", port: 0, allowedOrigins: [], cleanup: "report" }, noLog);
  const port = Number(new URL(server.url).port);
  const slow = (authorization) => new Promise((resolve) => {
    const began = Date.now();
    const socket = connect(port, "127.0.0.1");
    const seen = { text: "", ms: null, socket };
    socket.on("data", (d) => { seen.text += d; });
    socket.on("error", () => undefined);
    socket.on("close", () => { seen.ms = Date.now() - began; });
    socket.on("connect", () => { socket.write(`POST /v1/publish HTTP/1.1\r\nhost: x\r\n${authorization}content-length: 100\r\n\r\n{`); resolve(seen); });
  });
  const ask = () => fetch(`${server.url}/v1/publish`, { method: "POST", headers: { authorization: "Bearer real" }, body: JSON.stringify(REVIEW) });

  const nameless = await Promise.all(Array.from({ length: 100 }, () => slow("")));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(nameless.every((s) => s.ms !== null && s.text.startsWith("HTTP/1.1 401")), "answered and closed without waiting for the rest");

  const pretending = await Promise.all(Array.from({ length: 100 }, () => slow("authorization: Bearer x\r\n")));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(pretending.filter((s) => s.ms === null).length <= 64, "the oldest made room");
  const began = Date.now();
  assert.equal((await ask()).status, 401, "it was heard, and the platform asked");
  assert.ok(Date.now() - began < 1000);
  // The rest are given up within seconds, not kept.
  for (const end = Date.now() + 9000; pretending.some((s) => s.ms === null) && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(pretending.every((s) => s.ms !== null && s.ms < 8500), "all closed");
  await server.close();
  platform.closeAllConnections();
  platform.close();
});
