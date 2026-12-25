import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { BASE, DEFAULT_DESIGN } from "../../db/m1/draft-fields.cases.mjs";
import { DRAFT_BUCKET, startLocalBackend } from "./local-backend.mjs";
import { PUBLISHED_BUCKET, PUBLISHER_FUNCTIONS } from "../publisher/local-platform.mjs";

/**
 * The publishing journey against the local backend, as a browser would call it: the real functions of M1 and the M3 candidate, and the
 * real publisher program (services/publisher). Nothing here says anything about hosted Storage policies, tokens or time limits.
 */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("the photo the athlete saw")]);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

describe("the local publishing journey", () => {
  let backend, a, b;
  const call = async (path, { method = "POST", token, body, raw, type } = {}) => {
    const response = await fetch(backend.url + path, { method, headers: { apikey: backend.key, ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": type ?? "application/json" }, body: raw ?? (method === "GET" ? undefined : JSON.stringify(body ?? {})) });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, json, text };
  };
  const signIn = async (role) => {
    const { json } = await call("/auth/v1/token?grant_type=password", { body: { email: backend.identities[role].email, password: backend.identities[role].password } });
    return { token: json.access_token, uid: json.user.id, email: backend.identities[role].email };
  };
  const row = async (who, table, columns) => (await call(`/rest/v1/${table}?select=${columns}&owner_user_id=eq.${who.uid}`, { method: "GET", token: who.token })).json[0];
  const draft = (who) => row(who, "athlete_profile_drafts", "draft_id,revision,slug,hero_photo_path");
  const live = (who) => row(who, "athlete_profiles", "id,revision,slug,is_published,hero_photo_path");
  const save = async (who, changes) => { const d = await draft(who); const r = await call("/rest/v1/rpc/save_profile_draft", { token: who.token, body: { p_draft_id: d.draft_id, p_expected_revision: d.revision, p_changes: changes } }); assert.equal(r.status, 200, r.text); };
  const addPhoto = async (who, bytes = PNG, name = `${Math.random().toString(36).slice(2)}.png`) => {
    const path = `${who.uid}/hero/${name}`;
    assert.equal((await call(`/storage/v1/object/${DRAFT_BUCKET.name}/${path}`, { token: who.token, raw: bytes, type: "image/png" })).status, 200);
    await save(who, { hero_photo_path: path });
    return path;
  };
  /** The five values, as a review takes them when it opens. */
  const review = async (who, hash = undefined) => {
    const [d, l] = [await draft(who), await live(who)];
    return { p_draft_id: d.draft_id, p_draft_revision: d.revision, p_live_id: l.id, p_live_revision: l.revision, p_hero_sha256: hash === undefined ? (d.hero_photo_path ? sha(PNG) : null) : hash };
  };
  const publish = (who, five) => call("/__publisher/publish", { token: who.token, body: five });
  const check = (who, five) => call("/__publisher/check", { token: who.token, body: five });
  const page = async (slug) => (await call("/rest/v1/rpc/get_published_page", { body: { profile_slug: slug } })).json;
  const lab = (who, body) => call(`/__lab/publishing?email=${encodeURIComponent(who.email)}`, { body });
  const attempts = async (who) => (await backend.db.query("select state from public.published_media where owner_user_id = $1 order by created_at", [who.uid])).rows.map((r) => r.state);

  before(async () => { backend = await startLocalBackend({ port: 0 }); [a, b] = [await signIn("A"), await signIn("B")]; });
  after(() => backend.close());

  // RECOVERY-02 of the review of 2026-12-25: this check said "refused", and the next one published the same attempt.
  test("the username is taken by somebody else for a while: still open, never refused, and the same attempt is published once it is free", async () => {
    await save(b, { slug: "wanted-name" });
    const five = await review(b);
    const mine = (await live(a)).slug;
    const hold = (slug) => backend.db.query("update public.athlete_profiles set slug = $2 where owner_user_id = $1", [a.uid, slug]);
    const open = { outcome: "unknown", code: "23505", detail: null };
    // Taken between begin and commit, so that the publish itself meets it.
    backend.hooks.afterBegin = () => hold("wanted-name");
    let first;
    try { first = await publish(b, five); } finally { delete backend.hooks.afterBegin; }
    assert.deepEqual([first.status, first.json], [202, open]);
    for (let n = 0; n < 2; n += 1) assert.deepEqual((await check(b, five)).json, open);
    assert.deepEqual(await attempts(b), ["pending"], "and nothing else was begun");
    assert.equal((await live(b)).is_published, false);
    await hold(mine);
    assert.deepEqual((await check(b, five)).json, { outcome: "published", still_published: true });
    assert.deepEqual(await attempts(b), ["live"]);

    // The athlete does not wait but changes the page: now it is over, and stays so when the reason is gone.
    await save(b, { bio: "Second" });
    const next = await review(b);
    await lab(b, { next: "stop-after-begin" });
    await assert.rejects(publish(b, next), TypeError);
    await save(b, { bio: "Third" });
    for (let n = 0; n < 2; n += 1) assert.deepEqual((await check(b, next)).json, { outcome: "refused", code: "PT409", detail: "draft" });
  });

  test("a revision that is not saved yet is not refused for good, by the check or by the publish itself", async () => {
    const seen = await review(b);
    const five = { ...seen, p_draft_revision: seen.p_draft_revision + 1 };
    const count = (await attempts(b)).length;
    for (const ask of [check, publish, check]) assert.deepEqual((await ask(b, five)).json, { outcome: "unknown" });
    assert.equal((await attempts(b)).length, count);
    await save(b, { bio: "Now it is" });
    assert.deepEqual((await publish(b, five)).json, { outcome: "published", still_published: true });
  });

  test("draft, save, review, publish: a visitor gets the reviewed words, look and photo, and the public photo is a separate copy", async () => {
    const source = await addPhoto(a);
    await save(a, { bio: "Reviewed words", height_in: 71, weight_lb: 183, design_settings: { ...DEFAULT_DESIGN, look: "editorial" } });
    const { slug } = await draft(a);
    assert.equal(await page(slug), null, "nothing is public before");
    const answer = await publish(a, await review(a));
    assert.deepEqual([answer.status, answer.json], [200, { outcome: "published", still_published: true }]);
    const shown = await page(slug);
    assert.deepEqual([shown.profile.bio, shown.design.look, shown.profile.height_in, shown.design.layout.film], ["Reviewed words", "editorial", 71, "list"]);

    const published = shown.profile.hero_photo_path;
    assert.notEqual(published, source);
    assert.ok(!backend.objects.has(published) && !backend.publishedObjects.has(source), "neither place holds the other's object");
    const signed = await call(`/storage/v1/object/sign/${PUBLISHED_BUCKET}/${published}`);
    assert.equal(signed.status, 200);
    const bytes = Buffer.from(await (await fetch(`${backend.url}/storage/v1${signed.json.signedURL}`)).arrayBuffer());
    assert.deepEqual(bytes, PNG, "exactly the reviewed bytes");
    // The private photo has no link: not in its own bucket, and not by asking the published one for it.
    for (const path of [`${DRAFT_BUCKET.name}/${source}`, `${PUBLISHED_BUCKET}/${source}`]) assert.ok([401, 403, 404].includes((await call(`/storage/v1/object/sign/${path}`)).status), path);
    assert.ok(!JSON.stringify(shown).includes(source));
  });

  test("nobody can publish past the publisher: a browser calling commit is refused by the database, and nobody writes the public bucket or page", async () => {
    await save(a, { bio: "Not yet reviewed" });
    const begun = await call("/rest/v1/rpc/begin_publication", { token: a.token, body: await review(a) });
    assert.equal(begun.status, 200, begun.text);
    const commit = await call("/rest/v1/rpc/commit_publication", { token: a.token, body: { p_publication_id: begun.json.publication_id, p_owner: a.uid } });
    assert.deepEqual([commit.status, commit.json.code], [403, "42501"]);
    assert.equal((await call(`/storage/v1/object/${PUBLISHED_BUCKET}/${begun.json.destination_path}`, { token: a.token, raw: PNG, type: "image/png" })).status, 404);
    for (const path of ["/__publisher/publish", "/__publisher/check"]) assert.equal((await call(path, { body: await review(a) })).status, 401, "no token");
    assert.equal((await page((await draft(a)).slug)).profile.bio, "Reviewed words");
  });

  test("the publisher takes five values and no other: no account, path or bucket", async () => {
    const five = await review(a);
    for (const extra of [{ p_owner: b.uid }, { bucket: "x" }, { source_path: "x" }]) assert.equal((await publish(a, { ...five, ...extra })).status, 400);
    for (const bad of [{ ...five, p_draft_revision: "1" }, { ...five, p_live_id: null }, [five], null]) assert.equal((await publish(a, bad)).status, 400);
    const { p_live_id, ...missing } = five;
    assert.ok(p_live_id);
    assert.equal((await publish(a, missing)).status, 400);
    // Another athlete's ids do not reach another athlete's page.
    const other = await publish(b, five);
    assert.deepEqual([other.status, other.json.detail], [409, "draft"]);
  });

  test("a change in another tab after the review opened is refused, and the page stays as it was", async () => {
    const slug = (await draft(a)).slug;
    const before = await page(slug);
    const reviewed = await review(a);
    await save(a, { bio: "Typed in another tab" });
    const stale = await publish(a, reviewed);
    assert.deepEqual([stale.status, stale.json.code, stale.json.detail], [409, "PT409", "draft"]);
    // Between begin and commit too: the other tab saves while the publisher is copying the photo.
    const again = await review(a);
    backend.hooks.afterBegin = () => backend.db.query("update public.athlete_profile_drafts set bio = 'Typed at the last moment', revision = revision + 1 where owner_user_id = $1", [a.uid]);
    try { assert.equal((await publish(a, again)).json.detail, "draft"); } finally { delete backend.hooks.afterBegin; }
    // And a page taken down elsewhere since.
    const third = await review(b);
    await publish(b, third);
    const up = await live(b);
    assert.deepEqual((await publish(b, third)).json, { outcome: "published", still_published: true }, "the same review again: it was published, and is not published twice");
    assert.deepEqual(await live(b), up);
    assert.deepEqual(await page(slug), before);
  });

  test("the photo must still be the bytes that were seen: another fingerprint, a missing photo and a file that is not a picture are not published", async () => {
    const slug = (await draft(a)).slug;
    const before = await page(slug);
    const copies = backend.publishedObjects.size;
    const wrong = await publish(a, await review(a, "0".repeat(64)));
    assert.deepEqual([wrong.status, wrong.json], [202, { outcome: "unknown", code: "PHOTO", detail: "photo-changed" }], "the attempt is still open");
    const { hero_photo_path: path } = await draft(a);
    const kept = backend.objects.get(path);
    backend.objects.delete(path);
    assert.equal((await publish(a, await review(a))).json.detail, "photo-missing");
    const text = Buffer.from("this is not a picture");
    backend.objects.set(path, { ...kept, bytes: text });
    assert.equal((await publish(a, await review(a, sha(text)))).json.detail, "photo-unreadable");
    backend.objects.set(path, kept);
    assert.deepEqual(await page(slug), before);
    assert.equal(backend.publishedObjects.size, copies, "nothing was copied for any of them");
  });

  test("hidden Details, Story and Film are in no public output, and only what is hidden is left out", async () => {
    const film = [{ label: "SECRET film", url: "https://example.com/SECRET" }];
    await save(a, { bio: "SECRET story", highlight_links: film, design_settings: { ...DEFAULT_DESIGN, look: "prospect", order: ["details", "gallery", "nil", "film", "stats", "story", "results", "custom", "milestones"], hidden: ["details", "story", "film"] } });
    assert.equal((await publish(a, await review(a))).status, 200);
    const { slug } = await draft(a);
    const eighteen = (await call("/rest/v1/rpc/get_published_profile_by_slug", { body: { profile_slug: slug } })).json[0];
    const whole = await page(slug);
    for (const out of [eighteen, whole.profile]) assert.deepEqual([out.height_in, out.weight_lb, out.bio, out.highlight_links], [null, null, "", []]);
    assert.ok(!JSON.stringify([eighteen, whole]).includes("SECRET"));
    // Shown again: everything is back, in the athlete's own order, with nothing else hidden.
    await save(a, { bio: "Shown story", highlight_links: film, design_settings: { ...DEFAULT_DESIGN, look: "prospect", order: null, hidden: [] } });
    assert.equal((await publish(a, await review(a))).status, 200);
    const back = await page(slug);
    assert.deepEqual([back.profile.height_in, back.profile.weight_lb, back.profile.bio, back.profile.highlight_links, back.design.order], [71, 183, "Shown story", film, null]);
    const partial = await call("/rest/v1/rpc/save_profile_draft", { token: a.token, body: { p_draft_id: (await draft(a)).draft_id, p_expected_revision: (await draft(a)).revision, p_changes: { design_settings: { ...DEFAULT_DESIGN, order: ["film"] } } } });
    assert.deepEqual([partial.status, partial.json.details], [400, "design_settings.order:incomplete-order"]);
  });

  test("the published username stays with the account: it cannot be changed, and nobody else gets it, also while the page is down", async () => {
    const { slug } = await draft(a);
    const rename = { p_draft_id: (await draft(a)).draft_id, p_expected_revision: (await draft(a)).revision, p_changes: { slug: "another-name" } };
    const refused = await call("/rest/v1/rpc/save_profile_draft", { token: a.token, body: rename });
    // Whether the save or the publish says no, the public name does not move.
    if (refused.status === 200) assert.deepEqual([(await publish(a, await review(a))).json.detail, (await live(a)).slug], ["slug:locked", slug]);
    else assert.ok(["slug:locked", undefined, null].includes(refused.json.details));
    if (refused.status === 200) await save(a, { slug });
    assert.equal((await call("/rest/v1/rpc/unpublish_own_profile", { token: a.token })).json, true);
    assert.equal(await page(slug), null);
    // Someone who never published, asking for it at the very start.
    const c = await signIn("C");
    assert.equal((await call("/rest/v1/rpc/initialize_adult_participation", { token: c.token, body: { p_attestation_version: "v1", p_terms_version: "v1", p_privacy_version: "v1" } })).status, 200);
    const create = (name) => call("/rest/v1/rpc/create_profile_draft", { token: c.token, body: { p_fields: { ...BASE, hero_photo_path: null, slug: name } } });
    assert.equal((await create(slug)).json.code, "23505");
    assert.equal((await create("a-free-name")).status, 200);
    assert.equal((await publish(a, await review(a))).status, 200, "it is still this athlete's");
  });

  test("unpublishing works while publishing is off and for an athlete who may no longer publish; publishing does not", async () => {
    assert.equal((await publish(a, await review(a))).status, 200);
    const { slug } = await draft(a);
    const old = (await page(slug)).profile.hero_photo_path;
    await lab(a, { on: false });
    const { status, json: off } = await publish(a, await review(a));
    assert.deepEqual([status, off.outcome, off.code], [202, "unknown", "PT503"]);
    assert.notEqual(await page(slug), null, "switching off publishing takes no page down");
    assert.equal((await call("/rest/v1/rpc/unpublish_own_profile", { token: a.token })).json, true);
    assert.equal(await page(slug), null);
    assert.equal((await call(`/storage/v1/object/sign/${PUBLISHED_BUCKET}/${old}`)).status, 404, "no new link to its photo either");
    await lab(a, { on: true });
    assert.equal((await publish(b, await review(b))).status, 200);
    await backend.db.query("select private.revoke_pilot_invite($1)", [b.email]);
    assert.equal(await page((await live(b)).slug), null, "withdrawing the invitation took the page down already");
    const { json: ended } = await publish(b, await review(b));
    assert.deepEqual([ended.outcome, ended.code], ["unknown", "42501"]);
    assert.equal((await call("/rest/v1/rpc/unpublish_own_profile", { token: b.token })).status, 200);
    assert.equal(await page((await live(b)).slug), null);
  });

  test("the publisher's role holds its nine functions and no table but Storage's, cannot sign in, and no browser may ask for it", async () => {
    const { rows } = await backend.db.query("select p.oid::regprocedure::text as name from pg_proc p cross join lateral aclexplode(p.proacl) g where g.grantee = 'athlesite_publisher'::regrole order by 1");
    assert.deepEqual(rows.map((r) => `public.${r.name}`), PUBLISHER_FUNCTIONS);
    const [{ tables, rolcanlogin }] = (await backend.db.query("select (select count(*)::int from pg_class c where c.relkind in ('r', 'v') and c.relnamespace in ('public'::regnamespace, 'private'::regnamespace) and has_table_privilege('athlesite_publisher', c.oid, 'select, insert, update, delete')) as tables, rolcanlogin from pg_roles where rolname = 'athlesite_publisher'")).rows;
    assert.deepEqual([tables, rolcanlogin], [0, false]);
    const five = await review(a);
    for (const token of [a.token, undefined]) assert.ok([401, 403].includes((await call("/rest/v1/rpc/publication_status", { token, body: { p_owner: a.uid, ...five } })).status));
  });

  describe("an answer that never came", () => {
    test("after it worked: the check says published, and there was one attempt", async () => {
      const five = await review(a);
      const count = (await attempts(a)).length;
      await lab(a, { next: "lose-answer" });
      await assert.rejects(publish(a, five), TypeError);
      const { json } = await check(a, five);
      assert.deepEqual(json, { outcome: "published", still_published: true });
      assert.deepEqual((await check(a, five)).json, json, "asking again changes nothing");
      assert.equal((await attempts(a)).length, count + 1);
      // Taken down since: it says so, and does not bring it back.
      await call("/rest/v1/rpc/unpublish_own_profile", { token: a.token });
      assert.deepEqual((await check(a, five)).json, { outcome: "published", still_published: false });
      assert.equal((await live(a)).is_published, false);
    });

    test("when it stopped halfway: the check finishes that same attempt, and begins no other", async () => {
      const five = await review(a);
      const count = (await attempts(a)).length;
      await lab(a, { next: "stop-after-begin" });
      await assert.rejects(publish(a, five), TypeError);
      assert.equal((await live(a)).is_published, false);
      assert.deepEqual((await check(a, five)).json, { outcome: "published", still_published: true });
      const now = await attempts(a);
      assert.deepEqual([now.length, now.at(-1)], [count + 1, "live"]);
    });

    test("when it stopped halfway and the draft moved on: nothing is published", async () => {
      const five = await review(a);
      await lab(a, { next: "stop-after-begin" });
      await assert.rejects(publish(a, five), TypeError);
      await save(a, { bio: "Moved on" });
      const { json } = await check(a, five);
      assert.deepEqual([json.outcome, json.detail], ["refused", "draft"]);
    });

    test("when there is no trace of the request: the check does not know, starts nothing, and a saved change settles it", async () => {
      const five = await review(a);
      const before = await attempts(a);
      await lab(a, { next: "lose-request" });
      await assert.rejects(publish(a, five), TypeError);
      assert.deepEqual((await check(a, five)).json, { outcome: "unknown" });
      assert.deepEqual(await attempts(a), before);
      // It was only slow: it arrives after the check, and then the check says so.
      assert.equal((await publish(a, five)).json.outcome, "published");
      assert.deepEqual((await check(a, five)).json, { outcome: "published", still_published: true });
      const next = await review(a);
      await save(a, { bio: "A change settles it" });
      const count = (await attempts(a)).length;
      const settled = (await check(a, next)).json;
      assert.deepEqual([settled.outcome, settled.detail], ["refused", "draft"]);
      assert.equal((await publish(a, next)).json.detail, "draft", "also when that one arrives late");
      assert.equal((await attempts(a)).length, count);
    });

    test("an attempt that expired or was replaced is not reported as nothing published", async () => {
      const five = await review(a);
      await lab(a, { next: "stop-after-begin" });
      await assert.rejects(publish(a, five), TypeError);
      await backend.db.query("update public.published_media set expires_at = clock_timestamp() where owner_user_id = $1 and state = 'pending'", [a.uid]);
      assert.deepEqual((await check(a, five)).json, { outcome: "unknown" });
      // Replaced by the same review from another tab, between begin and commit.
      backend.hooks.afterBegin = async () => {
        delete backend.hooks.afterBegin;
        await backend.db.query("update public.published_media set state = 'abandoned' where owner_user_id = $1 and state = 'pending'", [a.uid]);
      };
      assert.deepEqual((await publish(a, five)).json, { outcome: "unknown" });
      assert.equal((await publish(a, five)).json.outcome, "published");
      assert.deepEqual((await check(a, five)).json, { outcome: "published", still_published: true });
    });

    test("when the publisher itself does not hear the commit: it asks again with the same id, and then the database; it says published only on the database's word, and otherwise that it does not know", async () => {
      const five = await review(a);
      const count = (await attempts(a)).length;
      backend.hooks.commitAnswer = (n) => { if (n === 0) throw new Error("connection lost"); };
      try { assert.deepEqual((await publish(a, five)).json, { outcome: "published", still_published: true }); } finally { delete backend.hooks.commitAnswer; }
      assert.equal((await attempts(a)).length, count + 1);
      await save(a, { bio: "And again" });
      const next = await review(a);
      backend.hooks.commitAnswer = () => { throw new Error("connection lost"); };
      try { assert.deepEqual((await publish(a, next)).json, { outcome: "published", still_published: true }, "no answer to either commit, but the database knows"); } finally { delete backend.hooks.commitAnswer; }
      await save(a, { bio: "And once more" });
      const third = await review(a);
      // From the first commit on nothing is heard, not even from the status: it is published, and this may not be said.
      let silent = false;
      backend.hooks.commitAnswer = () => { silent = true; throw new Error("connection lost"); };
      backend.hooks.request = (name) => { if (silent && name === "publication_status") throw new Error("connection lost"); };
      try {
        const lost = await publish(a, third);
        assert.deepEqual([lost.status, lost.json], [202, { outcome: "unknown" }]);
      } finally { delete backend.hooks.commitAnswer; delete backend.hooks.request; }
      assert.equal((await live(a)).is_published, true);
      assert.deepEqual((await check(a, third)).json, { outcome: "published", still_published: true });
    });
  });
});
