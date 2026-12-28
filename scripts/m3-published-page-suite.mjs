/**
 * Behavior of db/m3/01_published_page.sql with one connection. Run by m3-published-page-sql.test.mjs (PGlite)
 * and m3-published-page-postgres.test.mjs (a real server, which also has the races).
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { LOOK_OPTIONS, normalizeDesignSettings, parseDesignSettings, SECTION_KEYS } from "@/lib/design-settings";
import { readPublishedPageAnswer } from "@/lib/published-page";
import { normalizeStudioProfile, publicStudioView, renderStudioPage } from "@/lib/studio-render/index";
import { DEFAULT_DESIGN, DESIGN_BEFORE_07 } from "../db/m1/draft-fields.cases.mjs";
import { actor, calls, fieldsFor } from "./m1-drafts-suite.mjs";
import { publishCalls, publisher } from "./m1-publishing-suite.mjs";

export const EIGHTEEN = [
  "owner_user_id", "slug", "first_name", "last_name", "sport", "position", "class_year", "city", "state",
  "height_in", "weight_lb", "bio", "hero_photo_position_x", "hero_photo_position_y", "hero_photo_zoom",
  "hero_photo_path", "highlight_links", "is_published",
].sort();
export const pageOf = (db, slug, role = "anon") =>
  db.as({ role }, async () => (await db.rows("select public.get_published_page($1) as page", [slug]))[0].page);

/** What the public answer must say for a stored design. Written out here, not read from the SQL. */
const expected = (design, profile) => {
  const full = normalizeDesignSettings(design);
  const filled = {
    story: profile.bio !== "",
    film: profile.highlight_links.length > 0,
    details: profile.city !== "" || profile.state !== "" || profile.height_in !== null || profile.weight_lb !== null,
  };
  const shown = Object.keys(filled).filter((s) => filled[s] && !full.hidden.includes(s));
  return {
    ...full,
    layout: { ...full.layout, stats: "", gallery: "", film: "list" },
    order: full.order && [...full.order.filter((s) => shown.includes(s)), ...SECTION_KEYS.filter((s) => !shown.includes(s)).sort()],
    hidden: full.hidden.filter((s) => s === "details"),
  };
};

const reversed = [...SECTION_KEYS].reverse();
const FILM = [{ label: "Season film", url: "https://example.com/season" }];

export function publishedPageSuite(open) {
  let db;
  let close;
  before(async () => {
    const session = await open();
    close = session.close;
    db = publisher(actor({ query: session.query, run: session.run }));
    await db.call(publishCalls.switchTo(true));
  });
  after(() => close?.());

  const design = (changes = {}, layout = {}) => ({ ...DEFAULT_DESIGN, ...changes, layout: { ...DEFAULT_DESIGN.layout, ...layout } });
  const published = async (changes) => {
    const who = await db.athleteWithDraft(changes);
    await db.publishDraft(who.uid);
    return who;
  };

  test("every approved look, with every one of its choices, is published and read back", async () => {
    const { uid, slug } = await published({ bio: "Story", highlight_links: FILM, city: "Austin" });
    let read = 0;
    for (const [look, { palettes, types, covers }] of Object.entries(LOOK_OPTIONS)) {
      const most = Math.max(palettes.length, types.length, covers.length);
      for (let i = 0; i < most; i += 1) {
        const at = (list) => list[i % list.length];
        const chosen = design(
          { look, palette: at(palettes), type: at(types), accent: i % 2 ? "#12AB9F" : "", photo: at(["", "color", "mono", "duotone"]), intro: i % 2 === 0, motion: at(["full", "calm", "off"]), order: i % 2 ? reversed : null },
          { cover: at(covers), film: at(["", "list", "reel"]), mirror: i % 2 === 1, shade: i % 2 === 0 });
        // Written as one publish would write it: 20 attempts an hour is not what is tested here.
        await db.run(`update public.athlete_profiles set design_settings = '${JSON.stringify(chosen)}' where owner_user_id = '${uid}'`);
        await db.run(`update public.published_media set live_revision_committed = (select revision from public.athlete_profiles where owner_user_id = '${uid}') where owner_user_id = '${uid}' and state = 'live'`);
        const page = await pageOf(db, slug);
        assert.deepEqual(page.design, expected(chosen, page.profile), `${look} ${i}`);
        assert.equal(parseDesignSettings(page.design).ok, true, "the application accepts what it reads");
        read += 1;
      }
    }
    assert.ok(read >= 5 * 3);
  });

  test("the profile is exactly the 18-column read, which is unchanged, and nothing private is anywhere in the answer", async () => {
    const { uid, slug } = await published({
      bio: "Public story", highlight_links: FILM, height_in: 71, weight_lb: 183, school_or_team: "PRIVATE school",
      recruiting_contact: "PRIVATE contact", recruiting_notes: "PRIVATE notes", nil_contact: "PRIVATE nil", social_instagram: "PRIVATEhandle",
    });
    await db.save(uid, { bio: "PRIVATE next bio", design_settings: design({ look: "portrait", accent: "#ABCDEF" }) });
    for (const role of ["anon", "authenticated"]) {
      const page = await pageOf(db, slug, role);
      assert.deepEqual(Object.keys(page).sort(), ["contract", "design", "profile", "version"]);
      assert.deepEqual(Object.keys(page.profile).sort(), EIGHTEEN);
      const [row] = await db.rows("select to_jsonb(g) as row from public.get_published_profile_by_slug($1) g", [slug]);
      assert.deepEqual(page.profile, row.row);
      assert.equal(page.contract, 1);
      assert.equal(page.version, (await db.records(uid)).find((r) => r.state === "live").id);
      assert.equal(page.design.look, "cinematic", "the draft's newer look is not public");
      const text = JSON.stringify(page);
      const live = await db.liveOf(uid);
      for (const secret of ["PRIVATE", "ABCDEF", live.hero_source_path, live.hero_source_sha256, live.id]) assert.ok(!text.includes(secret), secret);
      assert.equal(readPublishedPageAnswer(page, slug)?.version, page.version, "the application's own reader accepts it");
    }
  });

  test("it does not tell which private sections were hidden, ordered or laid out, and a hidden section's words are gone", async () => {
    const { slug } = await published({
      bio: "HIDDEN story", highlight_links: [{ label: "HIDDEN film", url: "https://example.com/HIDDEN" }], height_in: 71, weight_lb: 183,
      design_settings: design({ hidden: ["nil", "stats", "story", "film", "details"], order: reversed }, { stats: "ledger", gallery: "folio" }),
    });
    const page = await pageOf(db, slug);
    // Another choice for a film nobody sees gives the same public design.
    const other = await published({ design_settings: design({ hidden: ["nil", "stats", "story", "film", "details"], order: reversed }, { film: "reel" }) });
    assert.deepEqual((await pageOf(db, other.slug)).design, page.design);
    assert.deepEqual(page.design.hidden, ["details"]);
    assert.deepEqual([page.design.layout.stats, page.design.layout.gallery], ["", ""]);
    assert.deepEqual(page.design.order, [...SECTION_KEYS].sort());
    assert.deepEqual([page.profile.bio, page.profile.highlight_links, page.profile.height_in, page.profile.weight_lb], ["", [], null, null]);
    assert.ok(!JSON.stringify(page).includes("HIDDEN"));
  });

  // PUBLIC-01 of the review of 2026-12-25: two pages that look the same told a visitor where the hidden sections had been put.
  test("where a section stands is told only if a visitor sees it: another place for a hidden one changes nothing", async () => {
    const WORDS = { bio: "Story", highlight_links: FILM, city: "Austin" };
    const rest = SECTION_KEYS.filter((s) => !["story", "film", "details"].includes(s));
    const answer = async (order, hidden, changes = WORDS) => (await pageOf(db, (await published({ ...changes, design_settings: design({ order: [...order, ...rest], hidden }) })).slug)).design;
    const orders = [["story", "film", "details"], ["film", "story", "details"], ["details", "film", "story"], ["film", "details", "story"]];
    const same = async (hidden, changes) => {
      const answers = [];
      for (const order of orders) answers.push(await answer(order, hidden, changes));
      return new Set(answers.map((a) => JSON.stringify(a))).size === 1 && answers[0];
    };
    const fixed = [...SECTION_KEYS].sort();
    const [both, all, one] = [await same(["story", "film"]), await same(["story", "film", "details"]), await same(["film", "details"])];
    assert.deepEqual([both.order, all.order, one.order], [["details", ...fixed.filter((s) => s !== "details")], fixed, ["story", ...fixed.filter((s) => s !== "story")]]);
    // An empty section is not seen either. So the answer does not tell a hidden one from an empty one.
    assert.deepEqual(await same([], { city: "Austin", bio: "", highlight_links: [] }), both);
    // Seen sections stand exactly as the athlete put them.
    for (const order of orders) {
      assert.deepEqual((await answer(order, [])).order.slice(0, 3), order);
      assert.deepEqual((await answer(order, ["film"])).order.slice(0, 2), order.filter((s) => s !== "film"));
    }
  });

  test("a page drawn from the public design is the page the whole design draws, in every look", async () => {
    const data = { firstName: "Test", lastName: "Athlete", sport: "basketball", position: "Guard", classYear: "2027", city: "Austin", state: "TX", heightIn: 71, weightLb: 183, bio: "One.\n\nTwo.", highlightLinks: FILM };
    const drawWith = (words) => (value) => renderStudioPage(publicStudioView(normalizeStudioProfile({ data: words, design: value })), { intro: "never" });
    let compared = 0;
    for (const look of Object.keys(LOOK_OPTIONS)) for (const order of [null, reversed]) for (const hidden of [[], ["details"], ["nil", "stats"], ["details", "gallery"], ["story", "film"], ["film"]]) {
      const whole = design({ look, order, hidden }, { stats: "ledger", gallery: "folio" });
      // As a commit stores them: a hidden section's words are not there.
      const words = { ...data, bio: hidden.includes("story") ? "" : data.bio, highlightLinks: hidden.includes("film") ? [] : FILM };
      const row = { bio: words.bio, highlight_links: words.highlightLinks, city: data.city, state: data.state, height_in: 71, weight_lb: 183 };
      const draw = drawWith(words);
      const [{ part }] = await db.rows("select private.public_design($1::text::jsonb, $2::text::jsonb) as part", [JSON.stringify(whole), JSON.stringify(row)]);
      assert.equal(draw(part), draw(whole), JSON.stringify({ look, order, hidden }));
      compared += 1;
    }
    assert.equal(compared, 60);
  });

  describe("it answers null, always the same", () => {
    test("for a page never published, one taken down, and a username nobody has", async () => {
      const never = await db.athleteWithDraft({});
      const down = await published({});
      assert.notEqual(await pageOf(db, down.slug), null);
      assert.equal(await db.callAs(down.uid, calls.unpublish()), true);
      for (const slug of [never.slug, down.slug, "nobody-has-this", "", null, down.slug.toUpperCase(), `${down.slug} `, "%"]) assert.equal(await pageOf(db, slug), null, String(slug));
      // Publishing again brings back one whole page.
      await db.publishDraft(down.uid);
      assert.equal((await pageOf(db, down.slug)).version, (await db.records(down.uid)).at(-1).id);
    });

    test("while an attempt is only begun, and after one that was refused, the earlier page stands whole", async () => {
      const { uid, slug } = await published({ bio: "one", design_settings: design({ look: "editorial" }) });
      const before = await pageOf(db, slug);
      await db.save(uid, { bio: "two", design_settings: design({ look: "prospect" }) });
      const record = await db.begin(uid);
      assert.deepEqual(await pageOf(db, slug), before);
      await assert.rejects(db.commit(record, uid), { code: "PT409", detail: "photo-missing" });
      assert.deepEqual(await pageOf(db, slug), before);
      await db.upload(record);
      await db.commit(record, uid);
      const now = await pageOf(db, slug);
      assert.deepEqual([now.profile.bio, now.design.look, now.version], ["two", "prospect", record.publication_id]);
    });

    test("when the row was written by anything but a publish, so its parts may not belong together", async () => {
      const { uid, slug } = await published({});
      await db.run(`update public.athlete_profiles set design_settings = design_settings || '{"look": "portrait"}' where owner_user_id = '${uid}'`);
      assert.equal(await pageOf(db, slug), null);
      assert.equal((await db.publicPage(slug)).length, 1, "the 18-column read alone cannot tell");
    });

    test("when the stored design is missing, malformed, or has a key nobody approved", async () => {
      const { uid, slug } = await published({});
      const store = async (value, version = 1) => {
        await db.run(`update public.athlete_profiles set design_settings = ${value === null ? "null" : `'${JSON.stringify(value)}'`}, design_settings_version = ${value === null ? "null" : version} where owner_user_id = '${uid}'`);
        await db.run(`update public.published_media set live_revision_committed = (select revision from public.athlete_profiles where owner_user_id = '${uid}') where owner_user_id = '${uid}' and state = 'live'`);
      };
      for (const bad of [null, {}, [], { ...DEFAULT_DESIGN, look: "x" }, { ...DEFAULT_DESIGN, secret: 1 }, { ...DEFAULT_DESIGN, accent: "red;}" }, { ...DEFAULT_DESIGN, order: ["film"] }]) {
        await store(bad);
        assert.equal(await pageOf(db, slug), null, JSON.stringify(bad));
      }
      await store(DESIGN_BEFORE_07);
      const page = await pageOf(db, slug);
      assert.deepEqual([page.design.motion, page.design.layout.shade], ["full", true], "a design of before 07 says what it means");
    });
  });

  test("its version says nothing about what the athlete did before, and is never used twice", async () => {
    const { uid, slug } = await db.athleteWithDraft({});
    for (let n = 0; n < 3; n += 1) await db.callAs(uid, calls.unpublish());
    const seen = new Set();
    for (let n = 0; n < 3; n += 1) {
      await db.publishDraft(uid);
      const page = await pageOf(db, slug);
      assert.match(page.version, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
      assert.equal("revision" in page, false);
      seen.add(page.version);
      // Deleted and made again, the row counts its revisions from 1 once more.
      await db.as(uid, () => db.run("delete from public.athlete_profiles; delete from public.athlete_profile_drafts"));
      await db.callAs(uid, calls.create(fieldsFor(uid, slug)));
    }
    assert.equal(seen.size, 3);
  });

  // One statement is one snapshot only while everything it calls is STABLE or IMMUTABLE: a VOLATILE function looks again.
  test("everything it reads with uses its own snapshot, and it cannot write", async () => {
    const rows = await db.rows(`select p.proname::text as name, p.provolatile::text as kind from pg_proc p where p.oid in (
      'public.get_published_page(text)'::regprocedure, 'public.get_published_profile_by_slug(text)'::regprocedure,
      'private.public_design(jsonb,jsonb)'::regprocedure, 'private.draft_design_settings_violation(jsonb)'::regprocedure,
      'private.section_is_hidden(jsonb,text)'::regprocedure) order by 1`);
    assert.deepEqual(rows, [
      { name: "draft_design_settings_violation", kind: "i" }, { name: "get_published_page", kind: "s" },
      { name: "get_published_profile_by_slug", kind: "s" }, { name: "public_design", kind: "i" }, { name: "section_is_hidden", kind: "i" },
    ]);
  });

  test("when the record of the publish is gone, names another photo, or belongs to another revision", async () => {
    for (const set of ["state = 'retired'", "destination_path = owner_user_id::text || '/hero/other.jpg'", "live_revision_committed = live_revision_committed + 1", "live_id = gen_random_uuid()"]) {
      const { uid, slug } = await published({});
      assert.notEqual(await pageOf(db, slug), null);
      await db.run(`update public.published_media set ${set} where owner_user_id = '${uid}' and state = 'live'`);
      assert.equal(await pageOf(db, slug), null, set);
    }
  });

  test("who may call it: a visitor and an athlete. Nobody may call its helper, and the checks of 04 still agree", async () => {
    const may = async (fn) => (await db.rows(`select r.role from unnest(array['anon', 'authenticated', 'service_role']) as r(role) where has_function_privilege(r.role, '${fn}', 'execute')`)).map((r) => r.role);
    assert.deepEqual(await may("public.get_published_page(text)"), ["anon", "authenticated"]);
    assert.deepEqual(await may("private.public_design(jsonb,jsonb)"), []);
    assert.deepEqual(await db.call("private.unexpected_callers()"), []);
    assert.deepEqual(await db.call("private.unexpected_writers()"), []);
  });
}
