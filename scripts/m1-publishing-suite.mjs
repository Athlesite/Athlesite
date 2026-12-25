/**
 * Behavior of db/m1/04_publishing.sql with one connection. Run by:
 *
 *  - m1-publishing-sql.test.mjs: PGlite, everywhere;
 *  - m1-publishing-postgres.test.mjs: a real PostgreSQL 17 server, which adds the races.
 *
 * Commits are made as the database owner, standing in for a publisher role that does not
 * exist. The published photo is a row in the stand-in storage.objects. Neither says anything
 * about hosted Storage or a real publisher credential.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { SECTION_KEYS } from "@/lib/design-settings";
import { DEFAULT_DESIGN } from "../db/m1/draft-fields.cases.mjs";
import { actor, calls, closeRecordOnly, fieldsFor, openRecordOnly } from "./m1-drafts-suite.mjs";

export const HASH = "a1".repeat(32);
export const BUCKET = "athlete-media-published";
const quoted = (value) => (value === null ? "null" : `'${value}'`);

export const publishCalls = {
  /** The five arguments, taken from what the athlete last saw. */
  begin: ({ draft_id, draft_revision, live_id, live_revision, hash }) =>
    `public.begin_publication(${quoted(draft_id)}, ${draft_revision}, ${quoted(live_id)}, ${live_revision}, ${quoted(hash)})`,
  commit: (id, uid) => `public.commit_publication(${quoted(id)}, ${quoted(uid)})`,
  switchTo: (value) => `private.set_publishing(${value})`,
};

/** `actor`, plus what publishing needs. */
export function publisher(db) {
  const seen = async (uid) => {
    const [draft, live] = [await db.draftOf(uid), await db.liveOf(uid)];
    return {
      draft_id: draft.draft_id, draft_revision: draft.revision,
      live_id: live.id, live_revision: live.revision,
      hash: draft.hero_photo_path ? HASH : null,
    };
  };
  const begin = async (uid, changes = {}) =>
    db.callAs(uid, publishCalls.begin({ ...(await seen(uid)), ...changes }));
  const upload = (record, bucket = BUCKET) =>
    record.destination_path
      ? db.run(`insert into storage.objects (bucket_id, name) values ('${bucket}', '${record.destination_path}')`)
      : undefined;
  const commit = (record, uid) => db.call(publishCalls.commit(record.publication_id, uid));
  const save = async (uid, changes) => {
    const { draft_id, revision } = await db.draftOf(uid);
    return db.callAs(uid, calls.save({ draft_id, revision }, changes));
  };
  const publishDraft = async (uid) => {
    const record = await begin(uid);
    await upload(record);
    await commit(record, uid);
    return record;
  };
  const records = (uid) =>
    db.rows(
      `select to_jsonb(m) as row from public.published_media m
       where owner_user_id = $1 order by created_at`, [uid]
    ).then((rows) => rows.map(({ row }) => row));

  /**
   * PUB-006. A SECURITY DEFINER function has its owner's powers, so who owns it is part of the
   * boundary: everything belongs to the role that applied the files, and no client role is that
   * role, belongs to it, or can put something of its own in its place.
   */
  async function checkOwnership(owner) {
    const objects = await db.rows(`
      select p.oid::regprocedure::text as name, pg_get_userbyid(p.proowner)::text as owner, p.prosecdef as definer
      from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
      union all
      select c.oid::regclass::text, pg_get_userbyid(c.relowner)::text, false
      from pg_class c where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace
      union all
      select 'schema private', pg_get_userbyid(n.nspowner)::text, false from pg_namespace n where n.nspname = 'private'`);
    for (const row of objects) assert.equal(row.owner, owner, `${row.name} belongs to ${row.owner}`);
    const definers = objects.filter((row) => row.definer).map((row) => row.name);
    for (const name of ["begin_publication(uuid,integer,uuid,integer,text)", "commit_publication(uuid,uuid)", "own_deletion_is_open()"]) {
      assert.ok(definers.includes(name), name);
    }
    const clients = await db.rows(`
      select r.role, pg_has_role(r.role, $1, 'member') as member, s.name as schema,
        has_schema_privilege(r.role, s.name, 'create') as can_create,
        (select rolsuper or rolcreaterole from pg_roles where rolname = r.role) as administrator
      from unnest(array['anon', 'authenticated', 'service_role']) as r(role)
      cross join unnest(array['public', 'private']) as s(name)`, [owner]);
    assert.equal(clients.length, 6);
    for (const { role, schema, member, can_create, administrator } of clients) {
      assert.deepEqual({ member, can_create, administrator }, { member: false, can_create: false, administrator: false }, `${role} ${schema}`);
    }
  }
  return { ...db, seen, begin, upload, commit, save, publishDraft, records, checkOwnership };
}

/** `open` builds a database from every M1 file and ends the first installation. */
export function publishingSuite(open) {
  let db;
  let close;
  before(async () => {
    const session = await open();
    close = session.close;
    db = publisher(actor({ query: session.query, run: session.run }));
  });
  after(() => close?.());

  const everything = async (uid) => [
    await db.draftOf(uid), await db.liveOf(uid), await db.records(uid),
  ];
  /**
   * Refused with this code and this reason. Nothing changed. Every PT409 and 23514 names its
   * reason, so a test that leaves it out is a mistake and fails.
   */
  async function refused(uid, work, code, detail) {
    assert.ok(detail || !["PT409", "23514"].includes(code), `say why this is a ${code}`);
    const before = await everything(uid);
    await assert.rejects(work(), (error) => {
      assert.equal(error.code, code, `${error.message} ${error.detail ?? ""}`);
      if (detail) assert.equal(error.detail, detail);
      return true;
    });
    assert.deepEqual(await everything(uid), before);
  }
  const expire = (record) =>
    db.run(`update public.published_media set expires_at = clock_timestamp() - interval '1 second' where id = '${record.publication_id}'`);

  describe("the switch", () => {
    test("starts off, and nobody can begin", async () => {
      assert.deepEqual(await db.rows("select id, enabled from public.publishing_switch"), [
        { id: true, enabled: false },
      ]);
      const { uid } = await db.athleteWithDraft();
      await refused(uid, () => db.begin(uid), "PT503");
    });

    test("each switch-off raises the generation, and switching on does not", async () => {
      const start = (await db.call(publishCalls.switchTo(true))).generation;
      assert.deepEqual(await db.call(publishCalls.switchTo(true)), { enabled: true, generation: start });
      assert.deepEqual(await db.call(publishCalls.switchTo(false)), { enabled: false, generation: start + 1 });
      assert.deepEqual(await db.call(publishCalls.switchTo(true)), { enabled: true, generation: start + 1 });
      await assert.rejects(db.call(publishCalls.switchTo(null)), { code: "22004" });
      await assert.rejects(db.run("insert into public.publishing_switch (id) values (false)"), { code: "23514" });
      await assert.rejects(db.run("insert into public.publishing_switch default values"), { code: "23505" });
    });

    test("off, and then off and on again, both stop an attempt in progress", async () => {
      const { uid } = await db.athleteWithDraft();
      const record = await db.begin(uid);
      await db.upload(record);
      await db.call(publishCalls.switchTo(false));
      await refused(uid, () => db.commit(record, uid), "PT503");
      await db.call(publishCalls.switchTo(true));
      await refused(uid, () => db.commit(record, uid), "PT409", "switched-off");
      await db.publishDraft(uid);
    });
  });

  describe("beginning", () => {
    test("records exactly what was reviewed, and publishes nothing", async () => {
      const { uid, slug } = await db.athleteWithDraft({ bio: "Hello" });
      await db.save(uid, { city: "Austin" });
      const seen = await db.seen(uid);
      const [draft, live] = await everything(uid);
      const answer = await db.begin(uid);
      const [record, ...others] = await db.records(uid);
      assert.deepEqual(others, []);
      assert.deepEqual(answer, {
        publication_id: record.id, source_path: draft.hero_photo_path, sha256: HASH,
        destination_path: record.destination_path, expires_at: answer.expires_at,
      });
      assert.match(record.destination_path, new RegExp(`^${uid}/hero/[0-9a-f]{32}\\.jpg$`));
      assert.equal(record.draft_id, seen.draft_id);
      assert.equal(record.draft_revision, 2);
      assert.equal(record.live_id, seen.live_id);
      assert.equal(record.live_revision_at_begin, 1);
      assert.equal(record.live_revision_committed, null);
      assert.equal(record.state, "pending");
      // Unknown until hosted gates H3 and H4, so it must not look like a known time.
      assert.equal(record.purge_after, null);
      assert.ok(record.expires_at > record.created_at);
      assert.deepEqual([await db.draftOf(uid), await db.liveOf(uid)], [draft, live]);
      assert.deepEqual(await db.publicPage(slug), []);
    });

    test("only an eligible athlete, and only for themself", async () => {
      const other = await db.athleteWithDraft();
      const { uid } = await db.athleteWithDraft();
      const mine = await db.seen(uid);
      const theirs = await db.seen(other.uid);
      await refused(uid, () => db.callAs(other.uid, publishCalls.begin(mine)), "PT409", "draft");
      await refused(uid, () => db.callAs(uid, publishCalls.begin({ ...mine, live_id: theirs.live_id })), "PT409", "live");
      await refused(uid, () => db.callAs("", publishCalls.begin(mine)), "42501");
      await refused(uid, () => db.callAs({ role: "anon" }, publishCalls.begin(mine)), "42501");
      const stranger = await db.user();
      await refused(uid, () => db.callAs(stranger.uid, publishCalls.begin(mine)), "42501");
    });

    test("not after a revocation, an opened deletion, or without adult approval", async () => {
      const stops = [
        (who) => db.call(`private.revoke_pilot_invite('${who.email}')`),
        (who) => db.run(openRecordOnly(who.uid)),
        (who) => db.run(`delete from public.athlete_participation where owner_user_id = '${who.uid}'`),
      ];
      for (const stop of stops) {
        const who = await db.athleteWithDraft();
        const record = await db.begin(who.uid);
        await db.upload(record);
        await stop(who);
        await refused(who.uid, () => db.begin(who.uid), "42501");
        await refused(who.uid, () => db.commit(record, who.uid), "42501");
      }
    });

    test("stale, missing and null revisions are refused", async () => {
      const { uid } = await db.athleteWithDraft();
      const cases = [
        [{ draft_revision: 2 }, "draft"], [{ draft_revision: null }, "draft"],
        [{ draft_id: randomUUID() }, "draft"], [{ draft_id: null }, "draft"],
        [{ live_revision: 2 }, "live"], [{ live_revision: null }, "live"],
        [{ live_id: randomUUID() }, "live"], [{ live_id: null }, "live"],
      ];
      for (const [change, detail] of cases) {
        await refused(uid, () => db.begin(uid, change), "PT409", detail);
      }
      const seen = await db.seen(uid);
      for (const [table, detail] of [["athlete_profiles", "live"], ["athlete_profile_drafts", "draft"]]) {
        await db.as(uid, () => db.run(`delete from public.${table}`));
        await refused(uid, () => db.callAs(uid, publishCalls.begin(seen)), "PT409", detail);
      }
    });

    test("the hash is present exactly when there is a photo, and well formed", async () => {
      const { uid } = await db.athleteWithDraft();
      await refused(uid, () => db.begin(uid, { hash: null }), "23514", "hero_sha256:missing");
      for (const hash of ["", "a".repeat(63), "a".repeat(65), "A1".repeat(32), "g".repeat(64), `${HASH}\n`]) {
        await refused(uid, () => db.begin(uid, { hash }), "23514", "hero_sha256:malformed");
      }
      await db.save(uid, { hero_photo_path: `${uid}/hero/photo.gif` });
      await refused(uid, () => db.begin(uid), "23514", "hero_photo_path:unsupported-type");
      await db.save(uid, { hero_photo_path: null });
      await refused(uid, () => db.begin(uid, { hash: HASH }), "23514", "hero_sha256:unexpected");
    });

    test("the whole draft is checked again, and needs a first name", async () => {
      const { uid } = await db.athleteWithDraft();
      // D-NAME-002. Every character JavaScript's trim() takes away, as the app's own check does, and
      // the ones that only look like nothing. A draft may still hold them.
      const blanks = [0x9, 0xa, 0xb, 0xc, 0xd, 0x20, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
        ...Array.from({ length: 11 }, (_, n) => 0x2000 + n)].map((code) => String.fromCodePoint(code));
      for (const blank of blanks) assert.equal(blank.trim(), "");
      // NEW-NAME-001. Marks of direction, joiners, fillers and the like, each by itself.
      const unseen = [0x85, 0xad, 0x34f, 0x61c, 0x115f, 0x1160, 0x180e, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202e, 0x2060,
        0x2066, 0x2069, 0x2800, 0x3164, 0xfe0f, 0xffa0, 0xe0020].map((code) => String.fromCodePoint(code));
      for (const first_name of ["", "   ", ...blanks, ...unseen, [...blanks, ...unseen].join("")]) {
        await db.save(uid, { first_name });
        await refused(uid, () => db.begin(uid), "23514", "first_name:required");
      }
      // Real names stay possible, also with such a character in them: \u200e and \u200f around, a joiner inside.
      for (const first_name of [
        "J", "\u00a0Zo\u00eb\u00a0", "\u674e", "\u0645\u06cc\u200c\u0646\u0627", "\u{1f3c0}", "Nguy\u1ec5n", "\u200f\u0645\u062d\u0645\u062f\u200f",
        "\u200e\u05e0\u05d5\u05e2\u05d4", "\uc9c0\ud6c8", "\u1112\u1161\u11ab", "\u0915\u094d\u200d\u0937", "O\u2019Neil", "Zoe\u0308", "\u{1f469}\u200d\u{1f3c0}", "7", "Test",
      ]) {
        await db.save(uid, { first_name });
        await db.begin(uid);
      }
      // Values no save would accept now, as if a rule had been added since.
      const old = [
        ["slug = 'studio-lab'", "slug:reserved-slug"],
        ["highlight_links = '[{\"label\": \"x\", \"url\": \"javascript:alert(1)\"}]'", "highlight_links[0].url:insecure-url"],
        ["hero_photo_path = 'someone-else/hero/a.jpg'", "hero_photo_path:invalid-path"],
      ];
      for (const [change, detail] of old) {
        const { uid: owner } = await db.athleteWithDraft();
        await db.run(`update public.athlete_profile_drafts set ${change} where owner_user_id = '${owner}'`);
        await refused(owner, () => db.begin(owner), "23514", detail);
      }
    });

    test("a new attempt gives up the earlier one", async () => {
      const { uid } = await db.athleteWithDraft();
      const first = await db.begin(uid);
      const second = await db.begin(uid);
      assert.notEqual(first.destination_path, second.destination_path);
      assert.deepEqual((await db.records(uid)).map((r) => r.state), ["abandoned", "pending"]);
      await db.upload(first);
      await db.upload(second);
      await refused(uid, () => db.commit(first, uid), "PT409", "abandoned");
      await db.commit(second, uid);
    });

    test("twenty attempts an hour, whatever became of them, and per athlete", async () => {
      const { uid } = await db.athleteWithDraft();
      const other = await db.athleteWithDraft();
      await db.publishDraft(uid);
      for (let n = 1; n < 20; n += 1) await db.begin(uid);
      await refused(uid, () => db.begin(uid), "PT429");
      await db.begin(other.uid);
      await db.run(
        `update public.published_media set created_at = created_at - interval '61 minutes'
         where id = (select id from public.published_media where owner_user_id = '${uid}' and state = 'abandoned' limit 1)`
      );
      await db.begin(uid);
      await refused(uid, () => db.begin(uid), "PT429");
    });
  });

  describe("committing", () => {
    test("publishes the reviewed snapshot, and nothing private", async () => {
      const secret = "PRIVATE-MARKER";
      const { uid, slug } = await db.athleteWithDraft({
        first_name: "Jo", last_name: "Doe", sport: "track", position: "Sprinter", class_year: "2027",
        city: "Austin", state: "TX", height_in: 70, weight_lb: 150, bio: "My story",
        hero_photo_position_x: 0.25, hero_photo_position_y: 0.75, hero_photo_zoom: 1.4,
        highlight_links: [
          { label: "One", url: "https://example.com/1" }, { label: "No link", url: "" },
          { label: "", url: "https://example.com/2" },
        ],
        school_or_team: secret, recruiting_status: "open", recruiting_contact: secret,
        recruiting_notes: secret, social_instagram: secret, social_website: secret,
        nil_open: true, nil_contact: secret, nil_interests: secret,
        profile_photo_path: null, design_settings: { ...DEFAULT_DESIGN, look: "portrait" },
      });
      await db.save(uid, { profile_photo_path: `${uid}/profile/${secret}.jpg` });
      const [draft, before] = await everything(uid);
      const record = await db.begin(uid);
      await db.upload(record);
      const answer = await db.commit(record, uid);
      assert.deepEqual(answer, { publication_id: record.publication_id, replayed: false, still_published: true });

      const live = await db.liveOf(uid);
      assert.deepEqual(await db.draftOf(uid), draft);
      const copied = [
        "slug", "first_name", "last_name", "sport", "position", "class_year", "city", "state",
        "height_in", "weight_lb", "bio", "hero_photo_position_x", "hero_photo_position_y",
        "hero_photo_zoom", "design_settings", "design_settings_version",
      ];
      const expected = {
        ...before, ...Object.fromEntries(copied.map((name) => [name, draft[name]])),
        highlight_links: [
          { label: "One", url: "https://example.com/1" }, { label: "", url: "https://example.com/2" },
        ],
        hero_photo_path: record.destination_path, hero_source_path: draft.hero_photo_path,
        hero_source_sha256: HASH, is_published: true, revision: before.revision + 1,
        published_at: live.published_at, updated_at: live.updated_at,
      };
      assert.deepEqual(live, expected);
      assert.ok(live.published_at);
      assert.ok(!JSON.stringify(live).includes(secret));

      const [page] = await db.publicPage(slug);
      assert.deepEqual(Object.keys(page).toSorted(), [
        "bio", "city", "class_year", "first_name", "height_in", "hero_photo_path",
        "hero_photo_position_x", "hero_photo_position_y", "hero_photo_zoom", "highlight_links",
        "is_published", "last_name", "owner_user_id", "position", "slug", "sport", "state", "weight_lb",
      ]);
      assert.equal(page.hero_photo_path, record.destination_path);

      const [stored] = await db.records(uid);
      assert.equal(stored.state, "live");
      assert.equal(stored.live_revision_at_begin, before.revision);
      assert.equal(stored.live_revision_committed, live.revision);
    });

    test("private values already on the live row are left alone", async () => {
      const { uid } = await db.athleteWithDraft({ school_or_team: "Draft school", nil_contact: "draft@example.com" });
      await db.run(`update public.athlete_profiles set school_or_team = 'Old school', nil_contact = 'old@example.com' where owner_user_id = '${uid}'`);
      await db.publishDraft(uid);
      const live = await db.liveOf(uid);
      assert.equal(live.school_or_team, "Old school");
      assert.equal(live.nil_contact, "old@example.com");
    });

    const FILM = [{ label: "Hidden film", url: "https://example.com/hidden" }];
    const others = ["stats", "results", "custom", "milestones", "gallery", "nil", "details"];
    const FULL_ORDER = [...SECTION_KEYS].reverse();
    // Height and weight are part of Details (founder decision, 2026-12-22).
    for (const [name, design, film, story, details] of [
      ["nothing hidden", {}, true, true, true],
      ["film hidden", { hidden: ["film"] }, false, true, true],
      ["story hidden", { hidden: ["gallery", "story"] }, true, false, true],
      ["film and story hidden", { hidden: ["story", "film"] }, false, false, true],
      ["details hidden", { hidden: ["details"] }, true, true, false],
      ["every other section hidden", { hidden: others }, true, true, false],
      ["all three hidden", { hidden: ["details", "film", "story"] }, false, false, false],
      ["a complete order", { order: FULL_ORDER }, true, true, true],
      ["hidden and in the order", { order: FULL_ORDER, hidden: ["film", "details"] }, false, true, false],
    ]) {
      test(`the public page never carries a section it does not show: ${name}`, async () => {
        const { uid, slug } = await db.athleteWithDraft({
          bio: "Hidden story", highlight_links: FILM, height_in: 71, weight_lb: 183, design_settings: { ...DEFAULT_DESIGN, ...design },
        });
        await db.publishDraft(uid);
        const [page] = await db.publicPage(slug);
        assert.equal(page.bio, story ? "Hidden story" : "");
        assert.deepEqual(page.highlight_links, film ? FILM : []);
        assert.deepEqual([page.height_in, page.weight_lb], details ? [71, 183] : [null, null]);
        const row = await db.liveOf(uid);
        assert.deepEqual([row.height_in, row.weight_lb], [page.height_in, page.weight_lb]);
        const live = JSON.stringify(row);
        if (!story) assert.ok(!live.includes("Hidden story"));
        if (!film) assert.ok(!live.includes("Hidden film") && !live.includes("example.com/hidden"));
        const draft = await db.draftOf(uid);
        assert.equal(draft.bio, "Hidden story");
        assert.deepEqual(draft.highlight_links, FILM);
        assert.deepEqual([draft.height_in, draft.weight_lb], [71, 183]);
      });
    }

    // 07_design_settings.sql: an order is null or complete. A section is left off a page by `hidden` alone, so an
    // order that leaves one out is refused, never read as hiding it.
    for (const [name, order] of [
      ["details", ["film", "story"]],
      ["film", ["story", "details"]],
      ["everything but film", ["film"]],
      ["the private sections", ["details", "film", "story"]],
      ["every section", []],
    ]) {
      test(`an order that leaves out ${name} is refused everywhere, and publishes nothing`, async () => {
        const { uid } = await db.athleteWithDraft({ bio: "Story", highlight_links: FILM, height_in: 71, weight_lb: 183 });
        await db.publishDraft(uid);
        const partial = { ...DEFAULT_DESIGN, order };
        const why = "design_settings.order:incomplete-order";
        await refused(uid, () => db.save(uid, { design_settings: partial }), "23514", why);
        // One stored before the rule: the page stays as it is, with every section on it.
        await db.run(`update public.athlete_profile_drafts set design_settings = '${JSON.stringify(partial)}' where owner_user_id = '${uid}'`);
        await refused(uid, () => db.begin(uid), "23514", why);
        const live = await db.liveOf(uid);
        assert.deepEqual([live.bio, live.highlight_links, live.height_in, live.weight_lb], ["Story", FILM, 71, 183]);
      });
    }

    test("hiding Details takes height and weight off a page that shows them; showing it brings them back", async () => {
      const { uid, slug } = await db.athleteWithDraft({ height_in: 71, weight_lb: 183 });
      const shown = async () => {
        await db.publishDraft(uid);
        const [page] = await db.publicPage(slug);
        return [page.height_in, page.weight_lb];
      };
      assert.deepEqual(await shown(), [71, 183]);
      await db.save(uid, { design_settings: { ...DEFAULT_DESIGN, hidden: ["details"] } });
      assert.deepEqual(await shown(), [null, null]);
      await db.save(uid, { design_settings: DEFAULT_DESIGN });
      assert.deepEqual(await shown(), [71, 183]);
    });

    test("hiding a section later removes it from the page; showing it brings it back", async () => {
      const { uid, slug } = await db.athleteWithDraft({ bio: "Story" });
      await db.publishDraft(uid);
      const bio = async () => (await db.publicPage(slug))[0].bio;
      assert.equal(await bio(), "Story");
      await db.save(uid, { design_settings: { ...DEFAULT_DESIGN, hidden: ["story"] } });
      assert.equal(await bio(), "Story", "the page changes only when it is published");
      await db.publishDraft(uid);
      assert.equal(await bio(), "");
      await db.save(uid, { design_settings: DEFAULT_DESIGN });
      await db.publishDraft(uid);
      assert.equal(await bio(), "Story");
    });

    test("malformed design settings count as hidden", async () => {
      const cases = [
        [null, true], [{}, true], [{ hidden: [] }, true], [{ hidden: null, order: null }, true],
        [{ hidden: "x", order: null }, true], [{ hidden: [], order: "film" }, true],
        [{ hidden: [], order: null }, false], [{ hidden: [], order: ["story"] }, false],
      ];
      for (const [design, hidden] of cases) {
        const value = design === null ? "null" : `'${JSON.stringify(design)}'::jsonb`;
        assert.equal(await db.call(`private.section_is_hidden(${value}, 'film')`), hidden, value);
      }
    });

    test("an update replaces the page and retires the earlier photo", async () => {
      const { uid } = await db.athleteWithDraft({ bio: "one" });
      const first = await db.publishDraft(uid);
      const one = await db.liveOf(uid);
      await db.save(uid, { bio: "two" });
      assert.equal((await db.liveOf(uid)).bio, "one");
      const second = await db.publishDraft(uid);
      const two = await db.liveOf(uid);
      assert.equal(two.bio, "two");
      assert.equal(two.hero_photo_path, second.destination_path);
      assert.notEqual(second.destination_path, first.destination_path);
      assert.equal(two.revision, one.revision + 1);
      assert.ok(two.published_at > one.published_at);
      assert.deepEqual((await db.records(uid)).map((r) => r.state), ["retired", "live"]);
    });

    test("without a photo there is no destination, and an earlier photo is dropped", async () => {
      const { uid, slug } = await db.athleteWithDraft();
      await db.publishDraft(uid);
      await db.save(uid, { hero_photo_path: null });
      const record = await db.publishDraft(uid);
      assert.equal(record.destination_path, null);
      assert.equal(record.source_path, null);
      const live = await db.liveOf(uid);
      for (const name of ["hero_photo_path", "hero_source_path", "hero_source_sha256"]) {
        assert.equal(live[name], null, name);
      }
      assert.equal((await db.publicPage(slug))[0].hero_photo_path, null);
    });

    test("the photo copy must be at the exact place in the published bucket", async () => {
      const { uid } = await db.athleteWithDraft();
      const record = await db.begin(uid);
      const missing = () => refused(uid, () => db.commit(record, uid), "PT409", "photo-missing");
      await missing();
      await db.upload(record, "athlete-media");
      await missing();
      await db.upload({ destination_path: record.destination_path.replace(/\.jpg$/, ".png") });
      await missing();
      await db.upload(record);
      await db.commit(record, uid);
    });

    test("an expired attempt, a changed draft and a changed page are refused", async () => {
      const attempts = [
        ["expired", (uid, record) => expire(record)],
        ["draft", (uid) => db.save(uid, { bio: "changed after review" })],
        ["draft", (uid) => db.as(uid, () => db.run("delete from public.athlete_profile_drafts"))],
        ["live", (uid) => db.callAs(uid, calls.unpublish())],
        ["live", (uid) => db.as(uid, () => db.run("delete from public.athlete_profiles"))],
      ];
      for (const [detail, change] of attempts) {
        const { uid, slug } = await db.athleteWithDraft();
        const record = await db.begin(uid);
        await db.upload(record);
        await change(uid, record);
        await refused(uid, () => db.commit(record, uid), "PT409", detail);
        assert.deepEqual(await db.publicPage(slug), []);
      }
    });

    test("a page deleted and made again is not the page that was reviewed", async () => {
      const { uid } = await db.athleteWithDraft();
      const record = await db.begin(uid);
      await db.upload(record);
      const before = await db.liveOf(uid);
      await db.as(uid, () => db.run("delete from public.athlete_profiles"));
      await db.callAs(uid, calls.create({}));
      const again = await db.liveOf(uid);
      assert.equal(again.revision, before.revision);
      assert.notEqual(again.id, before.id);
      await refused(uid, () => db.commit(record, uid), "PT409", "live");
    });

    test("another athlete's attempt, an unknown one and nulls are refused", async () => {
      const other = await db.athleteWithDraft();
      const { uid } = await db.athleteWithDraft();
      const record = await db.begin(uid);
      await db.upload(record);
      await refused(uid, () => db.commit(record, other.uid), "42501");
      await refused(uid, () => db.commit({ publication_id: randomUUID() }, uid), "42501");
      await refused(uid, () => db.commit({ publication_id: null }, uid), "42501");
      await refused(uid, () => db.commit(record, null), "22004");
      assert.deepEqual((await db.records(other.uid)), []);
    });

    test("committing again changes nothing and says whether it is still public", async () => {
      const { uid } = await db.athleteWithDraft();
      const record = await db.publishDraft(uid);
      const again = async (still_published) => {
        const before = await everything(uid);
        assert.deepEqual(await db.commit(record, uid), {
          publication_id: record.publication_id, replayed: true, still_published,
        });
        assert.deepEqual(await everything(uid), before);
      };
      await again(true);
      await expire(record);
      await again(true);
      await db.call(publishCalls.switchTo(false));
      await again(true);
      await db.call(publishCalls.switchTo(true));
      await db.callAs(uid, calls.unpublish());
      await again(false);
      await db.publishDraft(uid);
      await again(false);
      await db.as(uid, () => db.run("delete from public.athlete_profiles"));
      await again(false);
    });

    test("published_at is set by a commit and by nothing an athlete can do", async () => {
      const { uid } = await db.athleteWithDraft();
      const at = async () => (await db.liveOf(uid)).published_at;
      await db.begin(uid);
      assert.equal(await at(), null);
      await db.publishDraft(uid);
      const published = await at();
      assert.ok(published);
      await db.save(uid, { bio: "later" });
      await db.begin(uid);
      await db.callAs(uid, calls.unpublish());
      assert.equal(await at(), published);
      for (const sql of [
        "update public.athlete_profiles set published_at = now()",
        "update public.athlete_profiles set is_published = true",
        `insert into public.athlete_profiles (owner_user_id, slug, published_at) values ('${uid}', 'x-y-z', now())`,
      ]) {
        await assert.rejects(db.as(uid, () => db.run(sql)), { code: "42501" });
      }
      assert.equal(await at(), published);
      await assert.rejects(db.save(uid, { published_at: "2020-01-01" }), { code: "23514" });
    });

    test("an unpublished page can be published again", async () => {
      const { uid, slug } = await db.athleteWithDraft();
      await db.publishDraft(uid);
      await db.callAs(uid, calls.unpublish());
      assert.deepEqual(await db.publicPage(slug), []);
      await db.publishDraft(uid);
      assert.equal((await db.publicPage(slug)).length, 1);
    });

    test("other athletes' rows never change", async () => {
      const other = await db.athleteWithDraft();
      await db.publishDraft(other.uid);
      await db.begin(other.uid);
      const before = await everything(other.uid);
      const { uid } = await db.athleteWithDraft();
      await db.publishDraft(uid);
      await db.save(uid, { bio: "x" });
      await db.publishDraft(uid);
      assert.deepEqual(await everything(other.uid), before);
    });

    test("a failure at the very last step undoes the whole commit", async () => {
      const { uid, slug } = await db.athleteWithDraft();
      const record = await db.begin(uid);
      await db.upload(record);
      await db.run(`
        create function public.test_fail() returns trigger language plpgsql as $$
        begin if new.state = 'live' then raise exception 'injected' using errcode = 'XX001'; end if; return new; end $$`);
      await db.run("create trigger test_fail before update on public.published_media for each row execute function public.test_fail()");
      try {
        await refused(uid, () => db.commit(record, uid), "XX001");
        assert.deepEqual(await db.publicPage(slug), []);
      } finally {
        await db.run("drop function public.test_fail() cascade");
      }
      await db.commit(record, uid);
    });
  });

  describe("usernames", () => {
    test("the first publish takes the draft's username; another's is refused", async () => {
      const holder = await db.athleteWithDraft();
      const { uid, slug } = await db.athleteWithDraft();
      const record = await db.begin(uid);
      await db.upload(record);
      await db.save(uid, { slug: holder.slug });
      await refused(uid, () => db.begin(uid), "23505");
      const wish = `w${slug.slice(1)}`;
      await db.save(uid, { slug: wish });
      await db.publishDraft(uid);
      assert.equal((await db.publicPage(wish)).length, 1);
      assert.deepEqual(await db.publicPage(slug), []);
    });

    test("a username taken after begin is refused at commit", async () => {
      const { uid } = await db.athleteWithDraft();
      await db.save(uid, { slug: "wanted-by-two" });
      const record = await db.begin(uid);
      await db.upload(record);
      const quick = await db.athleteWithDraft();
      await db.save(quick.uid, { slug: "wanted-by-two" });
      await db.publishDraft(quick.uid);
      await refused(uid, () => db.commit(record, uid), "23505");
    });

    test("a username that has been public cannot change, even while unpublished", async () => {
      const { uid, slug } = await db.athleteWithDraft();
      await db.publishDraft(uid);
      await db.save(uid, { slug: "a-new-link" });
      await refused(uid, () => db.begin(uid), "23514", "slug:locked");
      await db.callAs(uid, calls.unpublish());
      await refused(uid, () => db.begin(uid), "23514", "slug:locked");
      await db.save(uid, { slug });
      await db.publishDraft(uid);
    });

    // NEW-NAME-001. Every character there is, by what Unicode says about it.
    test("what counts as seen follows Unicode, and refuses no letter, digit, mark or sign", async () => {
      const refusedOnes = new Set((await db.rows(`
        select n from generate_series(1, 1114111) as n
        where n not between 55296 and 57343 and not private.has_visible_character(chr(n))`)).map(({ n }) => n));
      const wrong = [];
      for (let n = 1; n <= 0x10ffff; n += 1) {
        if (n >= 0xd800 && n <= 0xdfff) continue;
        const c = String.fromCodePoint(n);
        // Signs that Unicode calls format characters, but that are drawn: Arabic, Syriac and Kaithi.
        const drawn = /[\u0600-\u0605\u06dd\u070f\u0890\u0891\u08e2\u{110bd}\u{110cd}]/u.test(c);
        // Drawn as nothing, whatever their category: the braille blank and the null notehead.
        const blank = n === 0x2800 || n === 0x1d159;
        const unseen = blank || !drawn && /[\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}]/u.test(c);
        if (unseen !== refusedOnes.has(n)) wrong.push(n.toString(16));
      }
      assert.deepEqual(wrong, []);
      assert.equal(await db.call("private.has_visible_character('')"), false);
      assert.equal(await db.call("private.has_visible_character(null)"), false);
    });

    // D-SLUG-001. Before, deleting the page and making it again let the username go.
    test("deleting the page, the draft or both does not let a published username go", async () => {
      const { uid, slug } = await db.athleteWithDraft();
      await db.publishDraft(uid);
      const wish = `n${slug.slice(1)}`;
      const create = (fields) => db.callAs(uid, calls.create(fieldsFor(uid, fields.slug)));
      const removeOwn = (table) => db.as(uid, () => db.run(`delete from public.${table}`));

      await db.save(uid, { slug: wish });
      await removeOwn("athlete_profiles");
      await refused(uid, () => create({ slug: wish }), "23514", "slug:locked");
      assert.equal(await db.liveOf(uid), undefined);
      await removeOwn("athlete_profile_drafts");
      await refused(uid, () => create({ slug: wish }), "23514", "slug:locked");
      assert.equal(await db.draftOf(uid), undefined, "a refusal leaves nothing behind");

      // Nobody else gets it meanwhile, by making a draft or by publishing one.
      const other = await db.athleteWithDraft();
      await db.save(other.uid, { slug });
      await refused(other.uid, () => db.begin(other.uid), "23505");
      const third = await db.athlete();
      await assert.rejects(db.callAs(third.uid, calls.create(fieldsFor(third.uid, slug))), { code: "23505" });

      // The athlete can always have it back, and it is still locked before it is published again.
      await create({ slug });
      assert.equal((await db.liveOf(uid)).published_at, null);
      await db.save(uid, { slug: wish });
      await refused(uid, () => db.begin(uid), "23514", "slug:locked");
      await db.save(uid, { slug });
      await db.publishDraft(uid);
      assert.equal((await db.publicPage(slug)).length, 1);
    });

    test("a username that was never public is still free to change, also after the page is deleted", async () => {
      const { uid, slug } = await db.athleteWithDraft();
      const next = `n${slug.slice(1)}`;
      await db.save(uid, { slug: next });
      await db.as(uid, () => db.run("delete from public.athlete_profiles"));
      await db.callAs(uid, calls.create(fieldsFor(uid, next)));
      assert.equal((await db.liveOf(uid)).slug, next);
      const other = await db.athleteWithDraft();
      await db.save(other.uid, { slug });
      await db.publishDraft(other.uid);
      assert.equal((await db.publicPage(slug)).length, 1);
    });

    test("the lock outlives the account, until a founder decides how it ends", async () => {
      const { uid, slug } = await db.athleteWithDraft();
      await db.publishDraft(uid);
      await db.openDeletion(uid);
      await db.run(`delete from auth.users where id = '${uid}'`);
      assert.equal(await db.liveOf(uid), undefined);
      const other = await db.athlete();
      await assert.rejects(db.callAs(other.uid, calls.create(fieldsFor(other.uid, slug))), { code: "23505" });
    });

    // A guard against mistakes of the tables' owner, and a wall for everyone else.
    test("no direct write changes, moves or removes a published username", async () => {
      const { uid, slug } = await db.athleteWithDraft();
      await db.publishDraft(uid);
      const other = await db.athleteWithDraft();
      const held = () => db.rows("select owner_user_id, slug from private.published_usernames where owner_user_id = $1", [uid]);
      assert.deepEqual(await held(), [{ owner_user_id: uid, slug }]);
      const at = `where owner_user_id = '${uid}'`;
      for (const mode of ["origin", "replica"]) {
        for (const [sql, code, detail] of [
          [`update private.published_usernames set slug = 'free-again' ${at}`, "55000", "slug:locked"],
          [`update private.published_usernames set owner_user_id = '${other.uid}' ${at}`, "55000", "slug:locked"],
          [`delete from private.published_usernames ${at}`, "55000", "slug:locked"],
          ["truncate private.published_usernames", "55000", "slug:locked"],
          [`update public.athlete_profiles set slug = 'free-again' ${at}`, "23514", "slug:locked"],
          [`update public.athlete_profiles set slug = 'free-again', published_at = null, is_published = false ${at}`, "23514", "slug:locked"],
        ]) {
          await db.run("begin");
          await db.run(`set local session_replication_role = '${mode}'`);
          await assert.rejects(db.run(sql), { code, detail }, `${mode}: ${sql}`);
          await db.run("rollback");
        }
      }
      // Whoever makes a page public by hand locks its username too.
      await db.run(`update public.athlete_profiles set is_published = true where owner_user_id = '${other.uid}'`);
      await assert.rejects(
        db.run(`update public.athlete_profiles set is_published = false, slug = 'free-again' where owner_user_id = '${other.uid}'`),
        { code: "23514", detail: "slug:locked" }
      );
      for (const role of ["anon", "authenticated", "service_role"]) {
        for (const sql of ["select * from private.published_usernames", `delete from private.published_usernames ${at}`]) {
          await assert.rejects(db.as({ role, uid }, () => db.run(sql)), { code: "42501" }, `${role}: ${sql}`);
        }
      }
      assert.deepEqual(await held(), [{ owner_user_id: uid, slug }]);
    });

    test("a commit that is undone locks nothing", async () => {
      const { uid } = await db.athleteWithDraft();
      const record = await db.begin(uid);
      await db.upload(record);
      await db.run("begin");
      await db.commit(record, uid);
      await db.run("rollback");
      assert.deepEqual(await db.rows("select 1 from private.published_usernames where owner_user_id = $1", [uid]), []);
    });
  });

  describe("tables and permissions", () => {
    test("the revision counts every change to the page", async () => {
      const { uid } = await db.athleteWithDraft();
      const revision = async () => (await db.liveOf(uid)).revision;
      assert.equal(await revision(), 1);
      await db.callAs(uid, calls.unpublish());
      assert.equal(await revision(), 2);
      await db.run(`update public.athlete_profiles set revision = 99 where owner_user_id = '${uid}'`);
      assert.equal(await revision(), 3, "a chosen number is ignored");
    });

    test("a new page's id and first revision cannot be chosen", async () => {
      const { uid, slug } = await db.athleteWithDraft();
      const { id } = await db.liveOf(uid);
      await db.run(`delete from public.athlete_profiles where owner_user_id = '${uid}'`);
      await db.run(`insert into public.athlete_profiles (id, owner_user_id, slug, revision) values ('${id}', '${uid}', '${slug}', 7)`);
      const again = await db.liveOf(uid);
      assert.notEqual(again.id, id);
      assert.equal(again.revision, 1);
    });

    test("inconsistent rows cannot be stored", async () => {
      const { uid } = await db.athleteWithDraft();
      const live = (change) => `update public.athlete_profiles set ${change} where owner_user_id = '${uid}'`;
      for (const change of [
        `hero_source_path = 'x'`, `hero_source_sha256 = '${HASH}'`, `design_settings = '{}'`,
        `design_settings_version = 1`, `bio = repeat('x', 5001)`, `slug = repeat('x', 31)`,
        `hero_source_path = 'x', hero_source_sha256 = 'nope'`,
      ]) {
        await assert.rejects(db.run(live(change)), { code: "23514" }, change);
      }
      await db.publishDraft(uid);
      await db.begin(uid);
      const media = (change, state) =>
        `update public.published_media set ${change} where owner_user_id = '${uid}' and state = '${state}'`;
      for (const [change, state, code] of [
        ["sha256 = null", "live", "23514"], ["state = 'done'", "live", "23514"],
        ["live_revision_committed = null", "live", "23514"],
        ["live_revision_committed = 1", "pending", "23514"],
        ["state = 'live', live_revision_committed = 1", "pending", "23505"],
      ]) {
        await assert.rejects(db.run(media(change, state)), { code }, change);
      }
    });

    test("no client role reaches the new tables", async () => {
      const rows = await db.rows(`
        select c.relname::text as name, c.relrowsecurity as rls, r.role, p,
          has_table_privilege(r.role, c.oid, p) as granted
        from pg_class c
        cross join unnest(array['anon', 'authenticated', 'service_role']) as r(role)
        cross join unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) as p
        where c.oid in ('public.publishing_switch'::regclass, 'public.published_media'::regclass)`);
      assert.equal(rows.length, 2 * 3 * 7);
      for (const row of rows) {
        assert.equal(row.rls, true, row.name);
        assert.equal(row.granted, false, `${row.role} ${row.p} ${row.name}`);
      }
      const policies = await db.rows(
        "select 1 as n from pg_policies where tablename in ('publishing_switch', 'published_media')"
      );
      assert.deepEqual(policies, []);
    });

    test("athletes may begin; no client role and not service_role may commit", async () => {
      const rows = await db.rows(`
        select p.proname::text as name, r.role, p.prosecdef as definer, p.proconfig as config,
          p.provolatile::text as volatile,
          has_function_privilege(r.role, p.oid, 'execute') as execute
        from pg_proc p cross join unnest(array['public', 'anon', 'authenticated', 'service_role']) as r(role)
        where p.pronamespace = 'public'::regnamespace
          and p.proname in ('begin_publication', 'commit_publication')`);
      assert.equal(rows.length, 8);
      for (const row of rows) {
        const allowed = row.name === "begin_publication" && row.role === "authenticated";
        assert.equal(row.execute, allowed, `${row.role} ${row.name}`);
        assert.equal(row.definer, true);
        assert.equal(row.volatile, "v");
        assert.deepEqual(row.config, ['search_path=""']);
      }
      const { uid } = await db.athleteWithDraft();
      const record = await db.begin(uid);
      await db.upload(record);
      for (const identity of [uid, { role: "anon" }, { role: "service_role", uid }]) {
        await refused(uid, () =>
          db.callAs(identity, publishCalls.commit(record.publication_id, uid)), "42501");
        await assert.rejects(db.callAs(identity, publishCalls.switchTo(true)), { code: "42501" });
      }
    });

    test("the functions belong to the role that applied the files, and no client can take them over", async () => {
      await db.checkOwnership(await db.call("current_user::text"));
      const commit = "public.commit_publication(uuid, uuid)";
      for (const role of ["anon", "authenticated", "service_role"]) {
        for (const sql of [
          `alter function ${commit} owner to ${role}`,
          `alter function ${commit} security invoker`,
          `grant execute on function ${commit} to ${role}`,
          `create or replace function public.commit_publication(p_publication_id uuid, p_owner uuid) returns jsonb language sql as 'select null::jsonb'`,
          "create function public.mine() returns int language sql as 'select 1'",
          "alter table public.athlete_profiles disable trigger count_profile_revision",
        ]) {
          await assert.rejects(db.as({ role }, () => db.run(sql)), { code: "42501" }, `${role}: ${sql}`);
        }
      }
      assert.equal(await db.call(`has_function_privilege('service_role', '${commit}', 'execute')`), false);
    });

    // PUB-001. The local platform grants service_role everything, as Supabase's defaults can, so
    // this shows the file takes it away. What a hosted project grants today is not known here.
    test("service_role cannot write the live page directly, switched on or off", async () => {
      const { uid, slug } = await db.athleteWithDraft();
      const other = await db.athleteWithDraft();
      await db.publishDraft(other.uid);
      const as = { role: "service_role" };
      for (const enabled of [true, false]) {
        await db.call(publishCalls.switchTo(enabled));
        for (const sql of [
          `update public.athlete_profiles set is_published = true where owner_user_id = '${uid}'`,
          `update public.athlete_profiles set published_at = now() where owner_user_id = '${uid}'`,
          `update public.athlete_profiles set slug = 'taken-over' where owner_user_id = '${other.uid}'`,
          `insert into public.athlete_profiles (owner_user_id, slug, is_published) values ('${uid}', 'x-y-z', true)`,
          `delete from public.athlete_profiles where owner_user_id = '${other.uid}'`,
          "truncate public.athlete_profiles",
        ]) {
          await assert.rejects(db.as(as, () => db.run(sql)), { code: "42501" }, sql);
        }
      }
      await db.call(publishCalls.switchTo(true));
      assert.deepEqual(await db.publicPage(slug), []);
      assert.equal((await db.publicPage(other.slug)).length, 1);
      const held = await db.rows(`
        select p from unnest(array['insert', 'update', 'delete', 'truncate', 'references', 'trigger']) as p
        where has_table_privilege('service_role', 'public.athlete_profiles', p)
           or (p in ('insert', 'update', 'references') and has_any_column_privilege('service_role', 'public.athlete_profiles', p))`);
      assert.deepEqual(held, []);
      // The only functions it can run with the owner's powers. None can publish: two read what
      // is public, and the last takes down the caller's own page.
      const definers = await db.rows(`
        select p.proname::text as name from pg_proc p
        where p.prosecdef and p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
          and has_function_privilege('service_role', p.oid, 'execute') order by 1`);
      assert.deepEqual(definers.map((row) => row.name), ["get_published_profile_by_slug", "is_publicly_referenced_media", "unpublish_own_profile"]);
      // Removing an account still works: its rows go as the table's owner.
      await db.run(`delete from auth.users where id = '${other.uid}'`);
      assert.equal(await db.liveOf(other.uid), undefined);
      const left = await db.rows(`
        select owner_user_id from public.athlete_participation where owner_user_id = $1
        union all select owner_user_id from public.participation_events where owner_user_id = $1`, [other.uid]);
      assert.deepEqual(left, []);
    });

    const PROTECTED = [
      "athlete_profiles", "athlete_profile_drafts", "athlete_participation", "participation_events",
      "pilot_invites", "account_deletions", "publishing_switch", "published_media",
    ];
    const writers = () => db.call("private.unexpected_writers()");
    /** Those, and every table in the schema private, as the check names them. */
    const owned = async () => [
      ...PROTECTED,
      ...(await db.rows("select 'private.' || relname as name from pg_class where relkind = 'r' and relnamespace = 'private'::regnamespace")).map(({ name }) => name),
    ];

    // Asked of PostgreSQL for every role there is, not read from the grants.
    test("no role but the owner can in effect write any table that decides or holds a page", async () => {
      const held = await db.rows(`
        select r.rolname::text as role, t.name, p
        from pg_roles r
        cross join unnest(array['${PROTECTED.join("', '")}']) as t(name)
        cross join unnest(array['insert', 'update', 'delete', 'truncate', 'references', 'trigger']) as p
        where not r.rolsuper and r.oid <> (select relowner from pg_class where oid = 'public.athlete_profiles'::regclass)
          and (has_table_privilege(r.oid, 'public.' || t.name, p)
            or (p in ('insert', 'update', 'references') and has_any_column_privilege(r.oid, 'public.' || t.name, p)))
        order by 1, 2`);
      assert.deepEqual(held.filter((row) => row.role !== "pg_write_all_data"), [
        { role: "authenticated", name: "athlete_profile_drafts", p: "delete" },
        { role: "authenticated", name: "athlete_profiles", p: "delete" },
      ]);
      assert.deepEqual(await writers(), []);
      // The other way to write a table one may not write: a view with its owner's rights.
      const views = await db.rows("select relname::text as name from pg_class where relkind in ('v', 'm') and relnamespace = 'public'::regnamespace");
      assert.deepEqual(views, []);
    });

    test("service_role cannot make anyone eligible", async () => {
      const { uid } = await db.user();
      const { uid: known, email } = await db.athlete();
      for (const sql of [
        `insert into public.athlete_participation (owner_user_id, bracket, status, attestation_version, terms_version, privacy_version) values ('${uid}', 'adult', 'approved', 'v1', 'v1', 'v1')`,
        `update public.athlete_participation set terms_version = 'v9' where owner_user_id = '${known}'`,
        `delete from public.athlete_participation where owner_user_id = '${known}'`,
        `insert into public.participation_events (owner_user_id, event_type, actor, actor_basis, basis_code) values ('${uid}', 'founder_reset', 'founder', 'founder_operation', 'founder_reset')`,
        "truncate public.participation_events",
        `insert into public.pilot_invites (email) values ('someone@example.com')`,
        `update public.pilot_invites set revoked_at = null where email = '${email}'`,
        `delete from public.account_deletions`,
      ]) {
        await assert.rejects(db.as({ role: "service_role" }, () => db.run(sql)), { code: "42501" }, sql);
      }
      assert.equal(await db.call(`private.owner_eligible('${uid}')`), false);
      assert.equal(await db.call(`private.owner_eligible('${known}')`), true);
    });

    // Each way back in, tried for real: the write works, the check names it, and publishing
    // cannot be switched on until it is gone.
    test("a grant made later by any route is named, and publishing cannot be switched on", async () => {
      const { uid } = await db.athleteWithDraft();
      const live = "public.athlete_profiles";
      const write = `update ${live} set bio = 'around' where owner_user_id = '${uid}'`;
      await db.run("create role test_group nologin");
      await db.run("create role test_other nologin");
      try {
        for (const { grant, undo, found, sql = write } of [
          { grant: `grant update, select on ${live} to public`, undo: `revoke update, select on ${live} from public`, found: "PUBLIC:UPDATE:athlete_profiles" },
          { grant: `grant update (bio) on ${live} to service_role`, undo: `revoke update (bio) on ${live} from service_role`, found: "service_role:UPDATE:athlete_profiles" },
          { grant: `grant update (bio) on ${live} to public`, undo: `revoke update (bio) on ${live} from public`, found: "PUBLIC:UPDATE:athlete_profiles" },
          { grant: `grant update on ${live} to test_group; grant test_group to service_role`, undo: `revoke test_group from service_role; revoke update on ${live} from test_group`, found: "test_group:UPDATE:athlete_profiles" },
          { grant: "grant pg_write_all_data to service_role", undo: "revoke pg_write_all_data from service_role", found: "service_role:member:pg_write_all_data" },
          {
            grant: "grant update on public.athlete_participation to service_role", undo: "revoke update on public.athlete_participation from service_role",
            found: "service_role:UPDATE:athlete_participation", sql: "update public.athlete_participation set updated_at = now() where false",
          },
        ]) {
          for (const part of grant.split("; ")) await db.run(part);
          await db.as({ role: "service_role" }, () => db.run(sql));
          assert.deepEqual(await writers(), [found], grant);
          await assert.rejects(db.call(publishCalls.switchTo(true)), { code: "55000", detail: found }, grant);
          // Switching off is never held up.
          assert.equal((await db.call(publishCalls.switchTo(false))).enabled, false);
          for (const part of undo.split("; ")) await db.run(part);
          assert.deepEqual(await writers(), [], undo);
        }

        // Rights a client role does not hold yet but could take up, and roles nobody expected.
        for (const [grant, undo, found] of [
          ["grant delete on public.pilot_invites to test_other", "revoke delete on public.pilot_invites from test_other", "test_other:DELETE:pilot_invites"],
          ["grant pg_write_all_data to test_other with inherit false", "revoke pg_write_all_data from test_other", "test_other:member:pg_write_all_data"],
          [`grant delete on ${live} to anon`, `revoke delete on ${live} from anon`, "anon:DELETE:athlete_profiles"],
          ["grant delete on private.deletion_addresses to test_other", "revoke delete on private.deletion_addresses from test_other", "test_other:DELETE:private.deletion_addresses"],
          [`grant trigger on ${live} to authenticated`, `revoke trigger on ${live} from authenticated`, "authenticated:TRIGGER:athlete_profiles"],
        ]) {
          await db.run(grant);
          assert.deepEqual(await writers(), [found]);
          await db.run(undo);
        }
        assert.equal((await db.call(publishCalls.switchTo(true))).enabled, true);
      } finally {
        await db.run("drop role test_group");
        await db.run("drop role test_other");
      }
    });

    test("a client role that can become the owner is named for every table", async () => {
      const owner = await db.call("current_user::text");
      await db.run(`grant "${owner}" to service_role with inherit false`);
      try {
        assert.deepEqual(await writers(), (await owned()).map((name) => `service_role:owner:${name}`).toSorted());
      } finally {
        await db.run(`revoke "${owner}" from service_role`);
      }
      assert.deepEqual(await writers(), []);
    });

    /** Whatever a failed test left it holding. Not left for the next test to trip over. */
    async function dropRole(role) {
      await db.run(`reassign owned by ${role} to current_user`);
      await db.run(`drop owned by ${role}`);
      await db.run(`drop role ${role}`);
    }

    // PUB-001C. Each caller really can run the function, publishing cannot be switched on, and the
    // reason names who and what.
    test("anyone unexpected who can run a sensitive function stops publishing being switched on", async () => {
      const commit = "public.commit_publication(uuid,uuid)";
      const owner = await db.call("(select pg_get_userbyid(relowner)::text from pg_class where oid = 'public.athlete_profiles'::regclass)");
      await db.run("create role test_group nologin");
      await db.run("create role test_other nologin");
      try {
        for (const { grant, undo, found, caller, fn = commit } of [
          { grant: `grant execute on function ${commit} to test_other`, undo: `revoke execute on function ${commit} from test_other`, found: `test_other:EXECUTE:${commit}`, caller: "test_other" },
          { grant: `grant execute on function ${commit} to public`, undo: `revoke execute on function ${commit} from public`, found: `PUBLIC:EXECUTE:${commit}`, caller: "anon" },
          { grant: `grant execute on function ${commit} to test_group; grant test_group to service_role`, undo: `revoke test_group from service_role; revoke execute on function ${commit} from test_group`, found: `test_group:EXECUTE:${commit}`, caller: "service_role" },
          { grant: `grant execute on function ${commit} to authenticated`, undo: `revoke execute on function ${commit} from authenticated`, found: `authenticated:EXECUTE:${commit}`, caller: "authenticated" },
          ...[
            "public.begin_publication(uuid,integer,uuid,integer,text)", "public.own_deletion_is_open()", "public.save_profile_draft(uuid,integer,jsonb)",
            "public.initialize_adult_participation(text,text,text)", "private.set_publishing(boolean)", "private.open_account_deletion(uuid)",
          ].map((fn) => ({ fn, grant: `grant execute on function ${fn} to service_role`, undo: `revoke execute on function ${fn} from service_role`, found: `service_role:EXECUTE:${fn}`, caller: "service_role" })),
          // Its owner can run it whatever is granted, and with its owner's powers.
          { grant: `alter function ${commit} owner to test_other`, undo: `alter function ${commit} owner to "${owner}"`, found: `test_other:owner:${commit}`, caller: "test_other" },
        ]) {
          for (const part of grant.split("; ")) await db.run(part);
          assert.equal(await db.call(`has_function_privilege('${caller}', '${fn}', 'execute')`), true, grant);
          await assert.rejects(db.call(publishCalls.switchTo(true)), { code: "55000", detail: found }, grant);
          assert.equal((await db.call(publishCalls.switchTo(false))).enabled, false);
          for (const part of undo.split("; ")) await db.run(part);
          assert.equal((await db.call(publishCalls.switchTo(true))).enabled, true, undo);
        }
      } finally {
        await dropRole("test_group");
        await dropRole("test_other");
      }
    });

    test("a private function that nobody locked down, or a second commit_publication, is named", async () => {
      for (const [fn, found] of [
        ["private.forgotten()", ["PUBLIC:EXECUTE:private.forgotten()"]],
        ["public.commit_publication(text)", ["PUBLIC", "anon", "authenticated", "service_role"].map((role) => `${role}:EXECUTE:public.commit_publication(text)`)],
      ]) {
        await db.run(`create function ${fn} returns int language sql as 'select 1'`);
        // Without the platform's default grants, only PUBLIC has it.
        const names = await db.call("private.unexpected_callers()");
        assert.ok(names.length > 0 && names.every((name) => found.includes(name)), names.join());
        assert.ok(names.includes(found[0]), names.join());
        await assert.rejects(db.call(publishCalls.switchTo(true)), { code: "55000", detail: names.join(", ") });
        await db.run(`drop function ${fn}`);
      }
      assert.equal((await db.call(publishCalls.switchTo(true))).enabled, true);
    });

    // Asked of PostgreSQL for every role there is, not read from the grants.
    test("no role but the owner and a signed-in athlete can in effect run a sensitive function", async () => {
      const held = await db.rows(`
        select r.rolname::text as role, p.oid::regprocedure::text as fn
        from pg_roles r cross join pg_proc p
        where not r.rolsuper and r.oid <> p.proowner and has_function_privilege(r.oid, p.oid, 'execute')
          and (p.pronamespace = 'private'::regnamespace or p.pronamespace = 'public'::regnamespace and p.proname in
            ('begin_publication', 'commit_publication', 'own_deletion_is_open', 'create_profile_draft', 'save_profile_draft',
             'initialize_adult_participation', 'record_acceptance_bundle'))
        order by 2`);
      assert.deepEqual(held, [
        "begin_publication(uuid,integer,uuid,integer,text)", "create_profile_draft(jsonb)", "initialize_adult_participation(text,text,text)",
        "own_deletion_is_open()", "record_acceptance_bundle(text,text,text)", "save_profile_draft(uuid,integer,jsonb)",
      ].map((fn) => ({ role: "authenticated", fn })));
    });

    // PUB-001D. What an athlete is allowed is allowed to them, not to every role that can become them.
    test("a role that can act as authenticated is named, except the API's own login", async () => {
      const { uid } = await db.athleteWithDraft();
      const found = "test_other:member:authenticated";
      await db.run("create role test_other nologin bypassrls");
      await db.run("create role authenticator nologin noinherit");
      try {
        await db.run("grant authenticated to test_other");
        // It inherits the athlete's right to delete, and row-level security does not hold it back.
        await db.run("begin");
        await db.run("set local role test_other");
        await db.run(`delete from public.athlete_profiles where owner_user_id = '${uid}'`);
        assert.equal(await db.call(`(select count(*)::int from public.athlete_profile_drafts where owner_user_id = '${uid}')`), 1);
        await db.run("reset role");
        assert.equal(await db.liveOf(uid), undefined);
        await db.run("rollback");
        await assert.rejects(db.call(publishCalls.switchTo(true)), { code: "55000", detail: found });
        await db.run("revoke authenticated from test_other");

        await db.run("grant authenticated to test_other with inherit false");
        await assert.rejects(db.call(publishCalls.switchTo(true)), { code: "55000", detail: found });
        await db.run("revoke authenticated from test_other");

        await db.run("grant authenticated to authenticator");
        assert.equal((await db.call(publishCalls.switchTo(true))).enabled, true);
        await db.run("grant authenticator to test_other");
        await assert.rejects(db.call(publishCalls.switchTo(true)), { code: "55000", detail: found });
      } finally {
        await dropRole("test_other");
        await dropRole("authenticator");
      }
      assert.equal((await db.call(publishCalls.switchTo(true))).enabled, true);
    });

    /**
     * Founder review of PR #54, finding 1. Hosted Supabase makes supabase_storage_admin a member of
     * authenticator, and the audit refused to install because of it. These are the attributes and the
     * membership of Supabase's public source and of the founder's report, not a copy of a hosted project.
     */
    async function withStorageLogin(work) {
      await db.run("create role authenticator nologin noinherit");
      await db.run("create role supabase_storage_admin nologin noinherit createrole");
      try {
        await db.run("grant anon, authenticated, service_role to authenticator");
        await db.run("grant authenticator to supabase_storage_admin");
        await work();
      } finally {
        await dropRole("supabase_storage_admin");
        await dropRole("authenticator");
      }
      assert.deepEqual(await writers(), []);
    }

    test("the platform's Storage login may be a member of the API's login", async () => {
      await withStorageLogin(async () => {
        assert.equal(await db.call("pg_has_role('supabase_storage_admin', 'authenticated', 'member')"), true);
        assert.deepEqual(await writers(), []);
        // What 04, 05 and 06 end with.
        await db.call("private.require_no_unexpected_access()");
        assert.equal((await db.call(publishCalls.switchTo(true))).enabled, true);
      });
    });

    test("the Storage login is let through for that one membership and nothing else", async () => {
      const commit = "public.commit_publication(uuid,uuid)";
      const storage = "supabase_storage_admin";
      const asAthlete = `${storage}:member:authenticated`;
      const owner = await db.call("(select pg_get_userbyid(relowner)::text from pg_class where oid = 'public.athlete_profiles'::regclass)");
      const everyTable = (role, names) => names.map((name) => `${role}:owner:${name}`);
      await withStorageLogin(async () => {
        await db.run("create role test_group nologin");
        try {
          for (const { grant, undo, found } of [
            // Another way to become an athlete, beside the one allowed.
            { grant: `grant authenticated to ${storage}`, undo: `revoke authenticated from ${storage}`, found: [asAthlete] },
            { grant: `grant authenticated to ${storage} with inherit false`, undo: `revoke authenticated from ${storage}`, found: [asAthlete] },
            { grant: `grant authenticated to ${storage} with inherit false, set false`, undo: `revoke authenticated from ${storage}`, found: [asAthlete] },
            {
              grant: `grant authenticated to test_group; grant test_group to ${storage}`,
              undo: `revoke test_group from ${storage}; revoke authenticated from test_group`, found: [asAthlete, "test_group:member:authenticated"],
            },
            {
              grant: `grant authenticator to test_group; grant test_group to ${storage}`,
              undo: `revoke test_group from ${storage}; revoke authenticator from test_group`, found: [asAthlete, "test_group:member:authenticated"],
            },
            // It could then hand the membership on.
            { grant: `grant authenticator to ${storage} with admin option`, undo: `revoke admin option for authenticator from ${storage}`, found: [asAthlete] },
            // Without the membership allowed, the other one is still refused.
            {
              grant: `revoke authenticator from ${storage}; grant authenticated to ${storage}`,
              undo: `revoke authenticated from ${storage}; grant authenticator to ${storage}`, found: [asAthlete],
            },
            // Row-level security is what keeps it to one athlete's rows at a time.
            { grant: `alter role ${storage} bypassrls`, undo: `alter role ${storage} nobypassrls`, found: [`${storage}:attribute:bypassrls`] },
            { grant: `grant pg_write_all_data to ${storage}`, undo: `revoke pg_write_all_data from ${storage}`, found: [`${storage}:member:pg_write_all_data`] },
            // The owner here is a superuser, who can be anyone, so this is a second way as well.
            { grant: `grant "${owner}" to ${storage}`, undo: `revoke "${owner}" from ${storage}`, found: [asAthlete, ...everyTable(storage, await owned())] },
            {
              grant: `grant update on public.athlete_profiles to ${storage}`, undo: `revoke update on public.athlete_profiles from ${storage}`,
              found: [`${storage}:UPDATE:athlete_profiles`],
            },
            {
              grant: `grant delete on public.athlete_profiles to ${storage}`, undo: `revoke delete on public.athlete_profiles from ${storage}`,
              found: [`${storage}:DELETE:athlete_profiles`],
            },
            { grant: `grant execute on function ${commit} to ${storage}`, undo: `revoke execute on function ${commit} from ${storage}`, found: [`${storage}:EXECUTE:${commit}`] },
            // Nobody else, whatever they are called and however they get there.
            { grant: "grant authenticator to test_group", undo: "revoke authenticator from test_group", found: ["test_group:member:authenticated"] },
            { grant: `grant ${storage} to test_group`, undo: `revoke ${storage} from test_group`, found: ["test_group:member:authenticated"] },
            ...["supabase_storage_admin2", "Supabase_Storage_Admin", "supabase_admin2", "supabase_realtime_admin"].map((name) => ({
              grant: `create role "${name}" nologin noinherit; grant authenticator to "${name}"`,
              undo: `drop role "${name}"`, found: [`${name}:member:authenticated`],
            })),
            // FR1-CLI-001. The login the Supabase CLI has made for itself, whatever it belongs to.
            { grant: "create role cli_login_postgres nologin", undo: "drop role cli_login_postgres", found: ["cli_login_postgres:role:present"] },
            { grant: "create role cli_login_other login", undo: "drop role cli_login_other", found: ["cli_login_other:role:present"] },
            {
              grant: `create role cli_login_postgres login noinherit; grant "${owner}" to cli_login_postgres`,
              undo: "drop role cli_login_postgres", found: ["cli_login_postgres:role:present", ...everyTable("cli_login_postgres", await owned())],
            },
            {
              grant: "create role cli_login_postgres login noinherit; grant authenticator to cli_login_postgres",
              undo: "drop role cli_login_postgres", found: ["cli_login_postgres:member:authenticated", "cli_login_postgres:role:present"],
            },
          ]) {
            for (const part of grant.split("; ")) await db.run(part);
            const detail = found.toSorted().join(", ");
            await assert.rejects(db.call(publishCalls.switchTo(true)), { code: "55000", detail }, grant);
            await assert.rejects(db.call("private.require_no_unexpected_access()"), { code: "55000", detail }, grant);
            for (const part of undo.split("; ")) await db.run(part);
            assert.deepEqual(await writers(), [], undo);
          }
        } finally {
          await dropRole("test_group");
        }
      });
    });

    test("any role that can become the owner is named, not only a client role", async () => {
      const owner = await db.call("(select pg_get_userbyid(relowner)::text from pg_class where oid = 'public.athlete_profiles'::regclass)");
      await db.run("create role test_other nologin");
      try {
        for (const how of ["", " with inherit false"]) {
          await db.run(`grant "${owner}" to test_other${how}`);
          const detail = (await owned()).map((name) => `test_other:owner:${name}`).toSorted().join(", ");
          await assert.rejects(db.call(publishCalls.switchTo(true)), { code: "55000", detail });
          await db.run(`revoke "${owner}" from test_other`);
        }
      } finally {
        await dropRole("test_other");
      }
      assert.equal((await db.call(publishCalls.switchTo(true))).enabled, true);
    });

    // PUB-001E. The two roles the rule above lets through are only safe while row-level security
    // holds for them.
    test("athletes, or the API's own login, skipping row-level security stops publishing being switched on", async () => {
      const { uid } = await db.athleteWithDraft();
      const refused = (detail) => assert.rejects(db.call(publishCalls.switchTo(true)), { code: "55000", detail });
      const removeAs = async (role) => {
        await db.run("begin");
        await db.run(`set local role ${role}`);
        await db.run(`delete from public.athlete_profiles where owner_user_id = '${uid}'`);
        await db.run("reset role");
        const left = await db.liveOf(uid);
        await db.run("rollback");
        return left === undefined ? "deleted" : "kept";
      };
      await db.run("create role authenticator nologin noinherit");
      await db.run("create role test_group nologin");
      try {
        // As Supabase describes it: it becomes one of the three, and has nothing of its own.
        await db.run("grant anon, authenticated, service_role to authenticator");
        await assert.rejects(removeAs("authenticator"), { code: "42501" });
        await db.run("rollback");
        assert.equal((await db.call(publishCalls.switchTo(true))).enabled, true);

        // Inheriting changes nothing while row-level security holds: BYPASSRLS is never inherited.
        await db.run("grant authenticated, service_role to authenticator with inherit true");
        assert.equal(await removeAs("authenticator"), "kept");
        assert.equal((await db.call(publishCalls.switchTo(true))).enabled, true);
        await db.run("alter role authenticator bypassrls");
        assert.equal(await removeAs("authenticator"), "deleted");
        await refused("authenticator:attribute:bypassrls");
        await db.run("alter role authenticator nobypassrls");

        assert.equal(await removeAs("authenticated"), "kept");
        for (const role of ["authenticated", "anon"]) {
          await db.run(`alter role ${role} bypassrls`);
          if (role === "authenticated") assert.equal(await removeAs(role), "deleted");
          await refused(`${role}:attribute:bypassrls`);
          await db.run(`alter role ${role} nobypassrls`);
        }
        for (const table of ["athlete_profiles", "athlete_profile_drafts"]) {
          await db.run(`alter table public.${table} disable row level security`);
          if (table === "athlete_profiles") assert.equal(await removeAs("authenticated"), "deleted");
          await refused(`PUBLIC:row-security-off:${table}`);
          await db.run(`alter table public.${table} enable row level security`);
        }

        // Whatever such a role may do, an athlete may do.
        for (const how of ["", " with inherit false"]) {
          for (const role of ["authenticated", "anon"]) {
            await db.run(`grant test_group to ${role}${how}`);
            await refused(`${role}:member:test_group`);
            await db.run(`revoke test_group from ${role}`);
          }
        }
      } finally {
        for (const role of ["anon", "authenticated"]) await db.run(`alter role ${role} nobypassrls`);
        for (const table of ["athlete_profiles", "athlete_profile_drafts"]) await db.run(`alter table public.${table} enable row level security`);
        await dropRole("test_group");
        await dropRole("authenticator");
      }
      assert.equal((await db.call(publishCalls.switchTo(true))).enabled, true);
    });

    // Founder decision of 2026-12-13; db/m1/05_end_unclaimed_invitation.sql.
    describe("opening a deletion and an invitation that was never claimed", () => {
      const open = (uid) => db.call(`private.open_account_deletion('${uid}')`);
      const inviteOf = async (email) =>
        (await db.rows(`
          select to_jsonb(i) || jsonb_build_object('shut_out_by', (
            select string_agg(a.owner_user_id::text, ',' order by a.owner_user_id)
            from private.deletion_addresses a where a.email = i.email
          )) as row
          from public.pilot_invites i where email = $1`, [email]))[0]?.row;
      const signUpAgain = async (email) => db.callAs((await db.user(email)).uid, calls.attest());

      test("the verified address loses its invitation, once, and a new account is refused", async () => {
        const { uid, email } = await db.user();
        await db.invite(email);
        assert.deepEqual(await open(uid), { deletion: "opened", unclaimed_invitation: "revoked" });
        const ended = await inviteOf(email);
        assert.ok(ended.revoked_at);
        assert.equal(ended.shut_out_by, uid);
        assert.equal(ended.owner_user_id, null);
        assert.deepEqual(await open(uid), { deletion: "already_open", unclaimed_invitation: "already_revoked" });
        assert.deepEqual(await inviteOf(email), ended);
        await db.run(`delete from auth.users where id = '${uid}'`);
        assert.equal(await signUpAgain(email), "refused");
        // Letting them back in takes a deliberate step.
        await assert.rejects(db.invite(email), { code: "55000", detail: "deletion:open" });
      });

      test("claimed one, then changed to another invited address: both end", async () => {
        const { uid, email } = await db.athlete();
        const next = `next-${email}`;
        await db.invite(next);
        await db.run(`update auth.users set email = '${next.toUpperCase()}' where id = '${uid}'`);
        assert.deepEqual(await open(uid), { deletion: "opened", unclaimed_invitation: "revoked" });
        assert.ok((await inviteOf(email)).revoked_at);
        assert.equal((await inviteOf(email)).shut_out_by, null);
        assert.equal((await inviteOf(next)).shut_out_by, uid);
        await db.run(`delete from auth.users where id = '${uid}'`);
        for (const address of [email, next]) assert.equal(await signUpAgain(address), "refused");
      });

      // INV-001B. Nothing here runs the opening again: the change of address itself must do it.
      const changeEmail = (uid, email) => db.run(`update auth.users set email = '${email}' where id = '${uid}'`);
      const removeUser = (uid) => db.run(`delete from auth.users where id = '${uid}'`);

      test("an address changed to while it is open loses an invitation that was already there", async () => {
        const { uid, email } = await db.athlete();
        const next = `next-${email}`;
        await db.invite(next);
        await open(uid);
        await changeEmail(uid, next.toUpperCase());
        const ended = await inviteOf(next);
        assert.ok(ended.revoked_at);
        assert.equal(ended.shut_out_by, uid);
        await removeUser(uid);
        await assert.rejects(db.run(`update public.pilot_invites set revoked_at = null where email = '${next}'`), { code: "55000" });
        for (const address of [email, next]) assert.equal(await signUpAgain(address), "refused");
      });

      test("an address changed to that has no invitation cannot be given one after the account is gone", async () => {
        const { uid, email } = await db.athlete();
        await open(uid);
        for (const next of [`one-${email}`, `two-${email}`]) await changeEmail(uid, next);
        await removeUser(uid);
        for (const next of [`one-${email}`, `two-${email}`]) {
          assert.equal((await inviteOf(next)).shut_out_by, uid);
          await assert.rejects(db.invite(next), { code: "55000", detail: "deletion:open" });
          assert.equal(await signUpAgain(next), "refused");
        }
      });

      test("an address first verified, or an account given back, while it is open is shut out too", async () => {
        const { uid, email } = await db.user(undefined, { confirmed: false });
        await db.invite(email);
        assert.equal((await open(uid)).unclaimed_invitation, "address_unknown");
        await changeEmail(uid, `typo-${email}`);
        assert.equal(await inviteOf(`typo-${email}`), undefined, "an unverified address is still left alone");
        await changeEmail(uid, email);
        assert.equal((await inviteOf(email)).revoked_at, null);
        await db.run(`update auth.users set email_confirmed_at = now() where id = '${uid}'`);
        assert.equal((await inviteOf(email)).shut_out_by, uid);

        const back = await db.user();
        await db.invite(back.email);
        await db.run(`update auth.users set deleted_at = now() where id = '${back.uid}'`);
        assert.equal((await open(back.uid)).unclaimed_invitation, "address_unknown");
        await db.run(`update auth.users set deleted_at = null where id = '${back.uid}'`);
        assert.equal((await inviteOf(back.email)).shut_out_by, back.uid);
      });

      test("changing an address does nothing to an account that is not being deleted", async () => {
        const never = await db.user();
        const closed = await db.user();
        await open(closed.uid);
        await db.run(closeRecordOnly(`owner_user_id = '${closed.uid}'`));
        for (const { uid, email } of [never, closed]) {
          await db.invite(`next-${email}`);
          await changeEmail(uid, `next-${email}`);
          assert.equal((await inviteOf(`next-${email}`)).revoked_at, null);
          assert.equal(await db.callAs(uid, calls.attest()), "initialized");
        }
      });

      test("an address changed to that another account has claimed is not touched, and the change goes through", async () => {
        const other = await db.athlete();
        const { uid } = await db.user();
        await open(uid);
        const before = await inviteOf(other.email);
        await changeEmail(uid, other.email);
        assert.deepEqual(await inviteOf(other.email), { ...before, shut_out_by: uid });
        assert.equal(await db.call(`private.owner_eligible('${other.uid}')`), true);
      });

      // INV-002B.
      test("an older address does not stand in for the last one", async () => {
        const { uid, email } = await db.user();
        await db.invite(email);
        await open(uid);
        await removeUser(uid);
        assert.deepEqual(await open(uid), { deletion: "already_open", unclaimed_invitation: "already_settled" });
        // Opened a second time, with nobody left to ask for the address it has now.
        await db.run(closeRecordOnly(`owner_user_id = '${uid}'`));
        assert.equal((await inviteOf(email)).shut_out_by, uid);
        for (const deletion of ["opened", "already_open"]) {
          assert.deepEqual(await open(uid), { deletion, unclaimed_invitation: "address_unknown" });
        }
      });

      test("after the Auth user is gone it says whether the last address was dealt with, invited or not", async () => {
        const invited = await db.user();
        await db.invite(invited.email);
        const moved = await db.athlete();
        const never = await db.user();
        const claimed = await db.user((await db.athlete()).email);
        for (const { uid } of [invited, moved, never, claimed]) await open(uid);
        await changeEmail(moved.uid, `next-${moved.email}`);
        const late = await db.athlete();
        for (const { uid } of [invited, moved, never, claimed, late]) await removeUser(uid);
        for (const { uid } of [invited, moved, never, claimed]) {
          assert.deepEqual(await open(uid), { deletion: "already_open", unclaimed_invitation: "already_settled" });
        }
        for (const deletion of ["opened", "already_open"]) {
          assert.deepEqual(await open(late.uid), { deletion, unclaimed_invitation: "address_unknown" });
        }
      });

      // The second review of the closeout: INV-001B, INV-001C and INV-002B once more.
      const restoreUser = (uid, email, { confirmed = true, deleted = false } = {}) => db.run(`
        insert into auth.users (id, email, email_confirmed_at, deleted_at)
        values ('${uid}', '${email}', ${confirmed ? "now()" : "null"}, ${deleted ? "now()" : "null"})`);
      const closeForTest = (uid) =>
        db.run(closeRecordOnly(`owner_user_id = '${uid}'`));
      const giveBack = (email) => db.run(`update public.pilot_invites set revoked_at = null where email = '${email}'`);

      test("an account made again under a uid being deleted has its new address shut out", async () => {
        for (const how of ["verified at once", "verified later", "given back later"]) {
          const { uid } = await db.user();
          await open(uid);
          await removeUser(uid);
          const next = `again-${randomUUID()}@example.com`;
          await db.invite(next);
          await restoreUser(uid, next.toUpperCase(), { confirmed: how !== "verified later", deleted: how === "given back later" });
          if (how !== "verified at once") {
            assert.equal((await inviteOf(next)).revoked_at, null, "nothing proven yet, so nothing ended");
            await db.run(`update auth.users set email_confirmed_at = now(), deleted_at = null where id = '${uid}'`);
          }
          assert.ok((await inviteOf(next)).revoked_at, how);
          await removeUser(uid);
          await assert.rejects(giveBack(next), { code: "55000", detail: "deletion:open" });
          assert.equal(await signUpAgain(next), "refused", how);
          assert.deepEqual(await open(uid), { deletion: "already_open", unclaimed_invitation: "already_settled" });
        }
      });

      test("an account made for a uid that is not being deleted keeps its invitation", async () => {
        const never = randomUUID();
        const closed = await db.user();
        await open(closed.uid);
        await removeUser(closed.uid);
        await closeForTest(closed.uid);
        for (const uid of [never, closed.uid]) {
          const email = `new-${uid}@example.com`;
          await db.invite(email);
          await restoreUser(uid, email);
          assert.equal(await db.callAs(uid, calls.attest()), "initialized");
        }
      });

      test("an address two deletions shut out stays out until both are closed, in either order", async () => {
        for (const firstClosed of [0, 1]) {
          const email = `${randomUUID()}@example.com`;
          await db.invite(email);
          const people = [];
          for (let n = 0; n < 2; n += 1) {
            const { uid } = await db.user(email);
            await open(uid);
            await removeUser(uid);
            assert.equal((await open(uid)).unclaimed_invitation, "already_settled");
            people.push(uid);
          }
          await closeForTest(people[firstClosed]);
          for (const sql of [
            `update public.pilot_invites set revoked_at = null where email = '${email}'`,
            `delete from public.pilot_invites where email = '${email}'`,
            `update public.pilot_invites set email = 'moved-${email}' where email = '${email}'`,
          ]) {
            await assert.rejects(db.run(sql), { code: "55000", detail: "deletion:open" }, sql);
          }
          assert.equal(await signUpAgain(email), "refused");
          await db.run(`delete from auth.users where email = '${email}'`);
          await closeForTest(people[1 - firstClosed]);
          assert.equal(await signUpAgain(email), "refused", "closing alone restores nothing");
          await db.run(`delete from auth.users where email = '${email}'`);
          await giveBack(email);
          assert.equal(await signUpAgain(email), "initialized");
        }
      });

      test("each of several addresses of several deletions is held by every deletion that shut it out", async () => {
        const [one, two] = [await db.user(), await db.user()];
        const shared = `shared-${randomUUID()}@example.com`;
        for (const { uid } of [one, two]) {
          await open(uid);
          await changeEmail(uid, shared);
          await changeEmail(uid, `after-${uid}@example.com`);
          await removeUser(uid);
        }
        await closeForTest(one.uid);
        await assert.rejects(giveBack(shared), { code: "55000" });
        await assert.rejects(giveBack(two.email), { code: "55000" });
        await giveBack(one.email);
        assert.equal(await signUpAgain(one.email), "initialized");
        assert.equal(await signUpAgain(shared), "refused");
      });

      test("an address that cannot be dealt with takes back the earlier answer", async () => {
        for (const start of ["changed", "made again"]) {
          const { uid } = await db.user();
          await open(uid);
          if (start === "changed") {
            await changeEmail(uid, "@example.com");
          } else {
            await removeUser(uid);
            assert.equal((await open(uid)).unclaimed_invitation, "already_settled");
            await restoreUser(uid, "@example.com");
          }
          for (const gone of [false, true, true]) {
            if (gone) await removeUser(uid);
            assert.deepEqual(await open(uid), { deletion: "already_open", unclaimed_invitation: "address_unknown" });
          }
          // A proper one later is a proper answer again.
          await restoreUser(uid, `good-${uid}@example.com`);
          await removeUser(uid);
          assert.equal((await open(uid)).unclaimed_invitation, "already_settled");
        }
      });

      test("an address another account claimed says so, and is held once that account is gone too", async () => {
        const other = await db.athlete();
        const { uid } = await db.user(other.email);
        for (const deletion of ["opened", "already_open"]) {
          assert.deepEqual(await open(uid), { deletion, unclaimed_invitation: "claimed_by_another" });
        }
        assert.equal(await db.call(`private.owner_eligible('${other.uid}')`), true);
        // The other account is not held by it: it can lose its invitation, or be deleted.
        assert.equal(await db.call(`private.revoke_pilot_invite('${other.email}')`), "revoked");
        assert.equal((await open(other.uid)).deletion, "opened");
        await closeForTest(other.uid);
        // As a future closing would remove it.
        await db.run("begin");
        await db.run("select set_config('athlesite.invite_change', 'close', true)");
        await db.run("alter table public.pilot_invites disable trigger guard_pilot_invite");
        await db.run(`delete from public.pilot_invites where email = '${other.email}'`);
        await db.run("alter table public.pilot_invites enable trigger guard_pilot_invite");
        await db.run("commit");
        await removeUser(uid);
        await assert.rejects(db.invite(other.email), { code: "55000", detail: "deletion:open" });
      });

      test("opening a closed deletion again shuts out every address it had", async () => {
        const { uid, email } = await db.user();
        await open(uid);
        await changeEmail(uid, `next-${email}`);
        await closeForTest(uid);
        await giveBack(email);
        await open(uid);
        for (const address of [email, `next-${email}`]) {
          assert.ok((await inviteOf(address)).revoked_at);
          await assert.rejects(giveBack(address), { code: "55000" });
        }
      });

      test("opened again after the address changed, it answers for the address of now", async () => {
        for (const [invited, answer] of [[true, "revoked"], [false, "none"]]) {
          const { uid, email } = await db.user();
          const next = `next-${email}`;
          if (invited) await db.invite(next);
          await open(uid);
          await closeForTest(uid);
          await changeEmail(uid, next);
          assert.deepEqual(await open(uid), { deletion: "opened", unclaimed_invitation: answer });
          for (const address of [email, next]) assert.equal((await inviteOf(address)).shut_out_by, uid);
          assert.deepEqual(await open(uid), { deletion: "already_open", unclaimed_invitation: "already_revoked" });
        }
      });

      // INV-001C.
      const settle = (uid, email) => db.call(`private.settle_deletion_address('${uid}', '${email}')`);

      test("a founder names the address of an account that is gone, and it is shut out like any other", async () => {
        for (const invited of [true, false]) {
          const { uid } = await db.athlete();
          const email = `last-${randomUUID()}@example.com`;
          if (invited) await db.invite(email);
          // Its deletion must be opened first: that also ends the invitation it claimed.
          await assert.rejects(settle(uid, email), { code: "P0002" });
          await removeUser(uid);
          await assert.rejects(settle(uid, email), { code: "P0002" });
          assert.equal((await open(uid)).unclaimed_invitation, "address_unknown");
          assert.equal(await settle(uid, ` ${email.toUpperCase()} `), invited ? "revoked" : "none");
          assert.equal(await settle(uid, email), "already_revoked");
          assert.equal((await inviteOf(email)).shut_out_by, uid);
          assert.equal((await open(uid)).unclaimed_invitation, "already_settled");
          await assert.rejects(db.run(`delete from public.pilot_invites where email = '${email}'`), { code: "55000" });
          await assert.rejects(db.run(`update public.pilot_invites set revoked_at = null where email = '${email}'`), { code: "55000" });
          assert.equal(await signUpAgain(email), "refused");
        }
      });

      test("an account removed before anything was recorded can still have its address shut out", async () => {
        const { uid, email } = await db.user();
        await db.invite(email);
        await removeUser(uid);
        await assert.rejects(open(uid), { code: "P0002" });
        await assert.rejects(settle(uid, "nobody"), { code: "22023" });
        await assert.rejects(open(uid), { code: "P0002" }, "a refusal records no deletion");
        assert.equal(await settle(uid, email), "revoked");
        assert.deepEqual(await open(uid), { deletion: "already_open", unclaimed_invitation: "already_settled" });
        await assert.rejects(db.run(`delete from public.pilot_invites where email = '${email}'`), { code: "55000" });
        assert.equal(await signUpAgain(email), "refused");
      });

      test("naming an address is refused where it would guess, and then records nothing", async () => {
        const other = await db.athlete();
        const present = await db.user();
        const gone = await db.athlete();
        const closed = await db.athlete();
        await removeUser(gone.uid);
        for (const { uid } of [present, gone, closed]) await open(uid);
        await db.run(closeRecordOnly(`owner_user_id = '${closed.uid}'`));
        const before = await inviteOf(other.email);
        for (const [uid, email, expected] of [
          [present.uid, `else-${present.email}`, { code: "55000", detail: "address:known" }],
          [closed.uid, closed.email, { code: "P0002" }],
          [gone.uid, other.email, { code: "55000", detail: "invite:claimed" }],
          [gone.uid, "@example.com", { code: "22023" }],
          [gone.uid, "", { code: "22023" }],
        ]) {
          await assert.rejects(settle(uid, email), expected, email);
        }
        await assert.rejects(db.call(`private.settle_deletion_address('${gone.uid}', null)`), { code: "22023" });
        assert.deepEqual(await inviteOf(other.email), before);
        assert.equal((await open(gone.uid)).unclaimed_invitation, "address_unknown");
        // The invitation the account itself claimed ended with it, and is a proper answer.
        assert.equal(await settle(gone.uid, gone.email), "none");
        assert.equal((await open(gone.uid)).unclaimed_invitation, "already_settled");
      });

      test("one a founder already revoked keeps its date, and is recorded", async () => {
        const { uid, email } = await db.user();
        await db.invite(email);
        await db.run(`update public.pilot_invites set revoked_at = '2026-01-01T00:00:00Z' where email = '${email}'`);
        assert.equal((await open(uid)).unclaimed_invitation, "already_revoked");
        const row = await inviteOf(email);
        assert.equal(new Date(row.revoked_at).toISOString(), "2026-01-01T00:00:00.000Z");
        assert.equal(row.shut_out_by, uid);
      });

      test("one that another account claimed is not touched", async () => {
        const other = await db.athlete();
        const { uid } = await db.user(other.email);
        const before = await inviteOf(other.email);
        assert.equal((await open(uid)).unclaimed_invitation, "claimed_by_another");
        assert.deepEqual(await inviteOf(other.email), { ...before, shut_out_by: uid });
        assert.equal(await db.call(`private.owner_eligible('${other.uid}')`), true);
      });

      test("an address that was never verified, or is gone, is reported and not guessed", async () => {
        const typo = await db.user(undefined, { confirmed: false });
        await db.invite(typo.email);
        assert.deepEqual(await open(typo.uid), { deletion: "opened", unclaimed_invitation: "address_unknown" });
        assert.equal((await inviteOf(typo.email)).revoked_at, null);

        const gone = await db.athlete();
        await db.run(`delete from auth.users where id = '${gone.uid}'`);
        assert.deepEqual(await open(gone.uid), { deletion: "opened", unclaimed_invitation: "address_unknown" });
      });

      test("a later failure in the same transaction leaves the invitation as it was", async () => {
        const { uid, email } = await db.user();
        await db.invite(email);
        const before = await inviteOf(email);
        await db.run("begin");
        assert.equal((await open(uid)).unclaimed_invitation, "revoked");
        await db.run("rollback");
        assert.deepEqual(await inviteOf(email), before);
        assert.equal(await db.call(`(select count(*)::int from public.account_deletions where owner_user_id = '${uid}')`), 0);
      });

      // INV-001.
      const BARRED = { code: "55000", detail: "deletion:open" };
      const signUp = async (email) => {
        const who = await db.user(email);
        return { who, answer: await db.callAs(who.uid, calls.attest()) };
      };

      test("an address that had no invitation cannot be given one while the deletion is open", async () => {
        const { uid, email } = await db.user();
        assert.deepEqual(await open(uid), { deletion: "opened", unclaimed_invitation: "none" });
        await assert.rejects(db.invite(email), BARRED);
        await db.run(`delete from auth.users where id = '${uid}'`);
        await assert.rejects(db.invite(email), { code: "55000", detail: "deletion:open" });
        assert.equal((await signUp(email)).answer, "refused");
      });

      test("the ended invitation cannot be deleted, moved or given back, before or after the account is gone", async () => {
        const { uid, email } = await db.user();
        await db.invite(email);
        await open(uid);
        const ended = await inviteOf(email);
        for (const gone of [false, true]) {
          if (gone) await db.run(`delete from auth.users where id = '${uid}'`);
          for (const sql of [
            `delete from public.pilot_invites where email = '${email}'`,
            `update public.pilot_invites set revoked_at = null where email = '${email}'`,
            `update public.pilot_invites set email = 'moved-${email}' where email = '${email}'`,
            `update public.pilot_invites set revoked_at = '2026-01-01' where email = '${email}'`,
          ]) {
            await assert.rejects(db.run(sql), BARRED, sql);
          }
          assert.deepEqual(await inviteOf(email), ended);
        }
        assert.equal(await db.call(`private.revoke_pilot_invite('${email}')`), "already_revoked");
        assert.equal((await signUp(email)).answer, "refused");
      });

      test("nor can the address the account has since changed to, by any route", async () => {
        const { uid, email } = await db.athlete();
        await open(uid);
        const [next, spare, ended] = [`next-${email}`, `spare-${email}`, `ended-${email}`];
        await db.invite(spare);
        await db.invite(ended);
        await db.run(`update public.pilot_invites set revoked_at = now() where email = '${ended}'`);
        await db.run(`update auth.users set email = '${next.toUpperCase()}' where id = '${uid}'`);
        await assert.rejects(db.invite(next), BARRED);
        await assert.rejects(db.run(`update public.pilot_invites set email = '${next}' where email = '${spare}'`), BARRED);
        await db.run(`update auth.users set email = '${ended}' where id = '${uid}'`);
        await assert.rejects(db.run(`update public.pilot_invites set revoked_at = null where email = '${ended}'`), BARRED);
      });

      test("other invitations are added, changed, ended, given back and deleted as before", async () => {
        await open((await db.user()).uid);
        const email = `${randomUUID()}@example.com`;
        await db.invite(email);
        await db.run(`update public.pilot_invites set revoked_at = now() where email = '${email}'`);
        await db.run(`update public.pilot_invites set revoked_at = null, email = 'b-${email}' where email = '${email}'`);
        await db.run(`delete from public.pilot_invites where email = 'b-${email}'`);
        await db.invite(email);
        assert.equal((await signUp(email)).answer, "initialized");
      });

      test("only once the deletion is closed can a founder let the address back in", async () => {
        const { uid, email } = await db.user();
        await db.invite(email);
        await open(uid);
        await db.run(`delete from auth.users where id = '${uid}'`);
        const restore = `update public.pilot_invites set revoked_at = null where email = '${email}'`;
        await assert.rejects(db.run(restore), BARRED);
        // No function closes a deletion yet. Only this test does, to see what follows.
        await db.run(closeRecordOnly(`owner_user_id = '${uid}'`));
        assert.equal((await signUp(email)).answer, "refused", "closing alone restores nothing");
        await db.run(`delete from auth.users where email = '${email}'`);
        await db.run(restore);
        const { who, answer } = await signUp(email);
        assert.equal(answer, "initialized");
        assert.equal(await db.call(`private.owner_eligible('${who.uid}')`), true);
        // Their own deletion later is a new one.
        assert.deepEqual(await open(who.uid), { deletion: "opened", unclaimed_invitation: "none" });
      });

      test("a second account's deletion takes over an address whose first deletion is closed", async () => {
        const first = await db.user();
        await open(first.uid);
        await db.run(`delete from auth.users where id = '${first.uid}'`);
        await db.run(closeRecordOnly(`owner_user_id = '${first.uid}'`));
        const second = await db.user(first.email);
        assert.deepEqual(await open(second.uid), { deletion: "opened", unclaimed_invitation: "already_revoked" });
        assert.equal((await inviteOf(first.email)).shut_out_by, [first.uid, second.uid].toSorted().join(","));
        await db.run(`delete from auth.users where id = '${second.uid}'`);
        await assert.rejects(db.run(`delete from public.pilot_invites where email = '${first.email}'`), BARRED);
      });

      // INV-002.
      test("it can be run again after the Auth user is gone, though no invitation was ever claimed", async () => {
        const known = await db.user();
        await db.invite(known.email);
        await open(known.uid);
        const before = await inviteOf(known.email);
        const unverified = await db.user(undefined, { confirmed: false });
        await open(unverified.uid);
        for (const { uid } of [known, unverified]) await db.run(`delete from auth.users where id = '${uid}'`);
        for (let run = 0; run < 2; run += 1) {
          assert.deepEqual(await open(known.uid), { deletion: "already_open", unclaimed_invitation: "already_settled" });
          assert.deepEqual(await inviteOf(known.email), before);
          assert.deepEqual(await open(unverified.uid), { deletion: "already_open", unclaimed_invitation: "address_unknown" });
        }
        await assert.rejects(open(randomUUID()), { code: "P0002" });
      });

      test("an address no invitation could have is unknown, and does not stop the deletion", async () => {
        const { uid } = await db.user("@example.com");
        assert.deepEqual(await open(uid), { deletion: "opened", unclaimed_invitation: "address_unknown" });
      });

      test("no client role can call it", async () => {
        const { uid } = await db.user();
        for (const identity of [uid, { role: "anon" }, { role: "service_role" }]) {
          for (const call of [
            `open_account_deletion('${uid}')`, `end_unclaimed_invitation('${uid}')`,
            `shut_out_address('${uid}', 'a@example.com')`, `settle_deletion_address('${uid}', 'a@example.com')`,
          ]) {
            await assert.rejects(db.callAs(identity, `private.${call}`), { code: "42501" });
          }
        }
      });
    });

    // PUB-003.
    describe("an attempt that expires after commit_publication has returned", () => {
      const waitUntilExpired = async (record) => {
        while (!(await db.call(`(select clock_timestamp() >= expires_at from public.published_media where id = '${record.publication_id}')`))) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      };
      async function almostExpired() {
        const { uid } = await db.athleteWithDraft();
        const record = await db.begin(uid);
        await db.upload(record);
        await db.run(`update public.published_media set expires_at = clock_timestamp() + interval '1 second' where id = '${record.publication_id}'`);
        return { uid, record };
      }

      test("is refused by COMMIT itself, and nothing of it remains", async () => {
        const { uid, record } = await almostExpired();
        const before = await everything(uid);
        await db.run("begin");
        assert.equal((await db.commit(record, uid)).still_published, true);
        await waitUntilExpired(record);
        await assert.rejects(db.run("commit"), { code: "PT409", detail: "expired" });
        assert.deepEqual(await everything(uid), before);
        // In one transaction now() never moves.
        const time = await db.call("now()::text");
        await new Promise((resolve) => setTimeout(resolve, 5));
        assert.notEqual(await db.call("now()::text"), time, "no transaction is left open");
      });

      test("one still valid at COMMIT is published", async () => {
        const { uid } = await db.athleteWithDraft();
        const record = await db.begin(uid);
        await db.upload(record);
        await db.run("begin");
        await db.commit(record, uid);
        await db.run("commit");
        assert.equal((await db.liveOf(uid)).is_published, true);
      });

      // KNOWN LIMIT, written down so that nobody claims more. See the comment in 04.
      test("limit: a caller that asks for the check early, then waits, is not stopped", async () => {
        const { uid, record } = await almostExpired();
        await db.run("begin");
        await db.commit(record, uid);
        await db.run("set constraints all immediate");
        await waitUntilExpired(record);
        await db.run("commit");
        assert.equal((await db.liveOf(uid)).is_published, true);
      });
    });

    // PUB-002. What scripts/delete-athlete-account.mjs asks before it deletes anything.
    test("an athlete can ask only whether their own deletion is open, and it stops everything", async () => {
      const { uid, slug, draft } = await db.athleteWithDraft();
      const other = await db.athleteWithDraft();
      const record = await db.begin(uid);
      await db.upload(record);
      const seen = await db.seen(uid);
      const isOpen = (identity) => db.callAs(identity, "public.own_deletion_is_open()");
      assert.equal(await isOpen(uid), false);
      // A revoked invitation is not an open deletion.
      const revoked = await db.athleteWithDraft();
      await db.call(`private.revoke_pilot_invite('${revoked.email}')`);
      assert.equal(await isOpen(revoked.uid), false);

      await db.call(`private.open_account_deletion('${uid}')`);
      assert.equal(await isOpen(uid), true);
      assert.equal(await isOpen(other.uid), false);
      for (const role of ["anon", "service_role"]) await assert.rejects(isOpen({ role, uid }), { code: "42501" });
      await assert.rejects(db.as(uid, () => db.rows("select 1 from public.account_deletions")), { code: "42501" });

      await refused(uid, () => db.commit(record, uid), "42501");
      await refused(uid, () => db.callAs(uid, publishCalls.begin(seen)), "42501");
      await refused(uid, () => db.callAs(uid, calls.save(draft, { bio: "x" })), "42501");
      for (const table of ["athlete_profile_drafts", "athlete_profiles"]) await db.as(uid, () => db.run(`delete from public.${table}`));
      await refused(uid, () => db.callAs(uid, calls.create(fieldsFor(uid, slug))), "42501");
      assert.deepEqual((await everything(uid)).slice(0, 2), [undefined, undefined]);
    });

    // Shows the function works for a caller with nothing but EXECUTE. The role and its grant
    // exist only inside this test; 04_publishing.sql creates neither.
    test("a stand-in publisher with only EXECUTE can commit and do nothing else", async () => {
      const { uid } = await db.athleteWithDraft();
      const record = await db.begin(uid);
      await db.upload(record);
      await db.run("create role test_publisher nologin noinherit nobypassrls");
      await db.run("grant usage on schema public to test_publisher");
      await db.run("grant execute on function public.commit_publication(uuid, uuid) to test_publisher");
      const as = { role: "test_publisher" };
      try {
        for (const table of ["athlete_profiles", "athlete_profile_drafts", "published_media", "publishing_switch"]) {
          await assert.rejects(db.as(as, () => db.run(`select 1 from public.${table}`)), { code: "42501" });
        }
        await assert.rejects(db.callAs(as, publishCalls.switchTo(true)), { code: "42501" });
        const seen = await db.seen(uid);
        await assert.rejects(db.callAs(as, publishCalls.begin(seen)), { code: "42501" });
        const answer = await db.callAs(as, publishCalls.commit(record.publication_id, uid));
        assert.equal(answer.still_published, true);
      } finally {
        await db.run("drop owned by test_publisher");
        await db.run("drop role test_publisher");
      }
    });
  });
}
