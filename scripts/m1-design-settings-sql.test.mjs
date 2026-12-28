/**
 * db/m1/07_design_settings.sql over every other M1 file, in PGlite: PostgreSQL 17 compiled to WebAssembly.
 * What it accepts is compared with the application in m1-draft-fields-suite.mjs, which also runs on a real
 * PostgreSQL 17 server. Here: that it changes three functions and nothing else, and that what a published
 * page shows is what the Studio's Preview shows.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { normalizeDesignSettings, SECTION_KEYS, serializeDesignSettings } from "@/lib/design-settings";
import { editorOrder, hiddenOf, normalizeForEditing } from "@/lib/studio-render/sections";
import { DEFAULT_DESIGN, DESIGN_BEFORE_07 } from "../db/m1/draft-fields.cases.mjs";
import {
  actor, BASE_SQL, DESIGN_SQL, END_INSTALL, INVITATION_SQL, M1_SQL, privateDraftSuite, PROJECT_STATE_SQL, PUBLISHING_SQL,
} from "./m1-drafts-suite.mjs";
import { publishCalls, publisher } from "./m1-publishing-suite.mjs";

const BEFORE_07 = [...BASE_SQL, M1_SQL, PUBLISHING_SQL, INVITATION_SQL, PROJECT_STATE_SQL];
const session = (db) => ({
  query: (select, parameters) => db.query(select, parameters),
  run: (statement) => db.exec(statement),
  close: () => db.close(),
});
const open = async () => {
  const db = new PGlite();
  for (const sql of [...BEFORE_07, DESIGN_SQL, END_INSTALL]) await db.exec(sql);
  return session(db);
};

describe("private drafts still behave the same, with the design of before 07", () => privateDraftSuite(open));

test("it replaces three functions and changes nothing else", async () => {
  const db = new PGlite();
  try {
    for (const sql of BEFORE_07) await db.exec(sql);
    const catalog = async () => (await db.query(`
      select 'function' as kind, p.oid::regprocedure::text as name, pg_get_functiondef(p.oid) as body, p.proacl::text as acl
      from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and p.prokind = 'f'
      union all
      select 'relation', c.oid::regclass::text, c.relkind::text || c.relrowsecurity::text, c.relacl::text
      from pg_class c where c.relnamespace in ('public'::regnamespace, 'private'::regnamespace, 'storage'::regnamespace)
      union all
      select 'policy', schemaname || '.' || tablename || '.' || policyname, coalesce(qual, '') || coalesce(with_check, ''), roles::text from pg_policies
      union all
      select 'trigger', tgrelid::regclass::text || '.' || tgname, pg_get_triggerdef(oid) || tgenabled::text, null from pg_trigger where not tgisinternal
      union all
      select 'constraint', conrelid::regclass::text || '.' || conname, pg_get_constraintdef(oid), null from pg_constraint where conrelid <> 0
      order by 1, 2`)).rows;
    const was = await catalog();
    await db.exec(DESIGN_SQL);
    const now = await catalog();
    assert.deepEqual(now.map((r) => `${r.kind} ${r.name}`), was.map((r) => `${r.kind} ${r.name}`));
    assert.deepEqual(now.map((r) => r.acl), was.map((r) => r.acl), "no right given or taken");
    assert.deepEqual(now.filter((r, i) => r.body !== was[i].body).map((r) => r.name), [
      "private.draft_design_options()", "private.draft_design_settings_violation(jsonb)", "private.section_is_hidden(jsonb,text)",
    ]);
    const callable = await db.query(`select r.role, p.oid::regprocedure::text as name
      from pg_proc p cross join unnest(array['anon', 'authenticated', 'service_role']) as r(role)
      where p.proname in ('draft_design_options', 'draft_design_settings_violation', 'section_is_hidden')
        and has_function_privilege(r.role, p.oid, 'execute')`);
    assert.deepEqual(callable.rows, []);
    // It can be applied again: nothing in it depends on being first.
    await db.exec(DESIGN_SQL);
    assert.deepEqual(await catalog(), now);
  } finally {
    await db.close();
  }
});

describe("what Preview shows is what publishing keeps", () => {
  let db;
  let close;
  before(async () => {
    const opened = await open();
    close = opened.close;
    db = publisher(actor(opened));
    await db.call(publishCalls.switchTo(true));
  });
  after(() => close?.());

  test("only `hidden` hides, for every section, whatever the order says", async () => {
    const orders = [null, [...SECTION_KEYS], [...SECTION_KEYS].reverse(), [], ["story"], SECTION_KEYS.filter((key) => key !== "film")];
    const hiddens = [[], ["film"], ["details", "story"], [...SECTION_KEYS]];
    let compared = 0;
    for (const order of orders) for (const hidden of hiddens) {
      const design = { ...DEFAULT_DESIGN, order, hidden };
      const { rows } = await db.rows(
        "select jsonb_object_agg(s, private.section_is_hidden($1::text::jsonb, s)) as rows from unnest($2::text[]) as s",
        [JSON.stringify(design), [...SECTION_KEYS]]
      ).then(([row]) => row);
      // The Studio, from the stored value, as it opens it: every section is placed, and hidden ones are left out.
      const profile = normalizeForEditing({ data: {}, design: normalizeDesignSettings(design) });
      const placed = editorOrder(profile, []);
      assert.deepEqual([...placed].sort(), [...SECTION_KEYS].sort(), "no section is ever lost");
      for (const section of SECTION_KEYS) {
        assert.equal(rows[section], hiddenOf(profile).includes(section), `${section} in ${JSON.stringify({ order, hidden })}`);
        compared += 1;
      }
    }
    assert.equal(compared, 216);
  });

  test("a design that cannot be read still hides everything", async () => {
    for (const design of ["null", "'{}'::jsonb", `'{"hidden":[]}'::jsonb`, `'{"hidden":null,"order":null}'::jsonb`, `'{"hidden":"x","order":null}'::jsonb`, `'{"hidden":[],"order":"film"}'::jsonb`]) {
      assert.equal(await db.call(`private.section_is_hidden(${design}, 'film')`), true, design);
    }
  });

  const FILM = [{ label: "Season film", url: "https://example.com/season" }];

  test("a page publishes the look it was reviewed with, and Film with it", async () => {
    const design = {
      ...DEFAULT_DESIGN, look: "highlight", motion: "calm", order: [...SECTION_KEYS].reverse(),
      layout: { ...DEFAULT_DESIGN.layout, cover: "sideline", shade: false },
    };
    const { uid, slug } = await db.athleteWithDraft({ bio: "Story", highlight_links: FILM, design_settings: design });
    await db.publishDraft(uid);
    assert.deepEqual((await db.liveOf(uid)).design_settings, design);
    const [page] = await db.publicPage(slug);
    assert.deepEqual(page.highlight_links, FILM);
    assert.equal(page.bio, "Story");
    assert.equal("design_settings" in page, false, "the public read is unchanged: it does not return the design");
    await db.save(uid, { design_settings: { ...design, hidden: ["film", "story"] } });
    await db.publishDraft(uid);
    const [after] = await db.publicPage(slug);
    assert.deepEqual([after.highlight_links, after.bio], [[], ""]);
  });

  test("an order saved before 07 with Film missing is refused at publishing, never published without Film", async () => {
    const { uid, slug } = await db.athleteWithDraft({ highlight_links: FILM, design_settings: DESIGN_BEFORE_07 });
    const short = { ...DESIGN_BEFORE_07, order: ["story", "details"] };
    await assert.rejects(db.save(uid, { design_settings: short }), (error) => {
      assert.equal(error.code, "23514");
      assert.equal(error.detail, "design_settings.order:incomplete-order");
      return true;
    });
    await db.run(`update public.athlete_profile_drafts set design_settings = '${JSON.stringify(short)}' where owner_user_id = '${uid}'`);
    await db.save(uid, { bio: "Other fields still save" });
    await assert.rejects(db.publishDraft(uid), { code: "23514", detail: "design_settings.order:incomplete-order" });
    // The next design save by the application writes the order out in full, and then the page has Film, as Preview does.
    await db.save(uid, { design_settings: serializeDesignSettings(normalizeDesignSettings(short)) });
    await db.publishDraft(uid);
    const [page] = await db.publicPage(slug);
    assert.deepEqual(page.highlight_links, FILM);
  });
});
