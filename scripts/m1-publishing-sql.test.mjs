/**
 * db/m1/04_publishing.sql in PGlite: PostgreSQL 17 compiled to WebAssembly, one connection.
 * Quick feedback on any machine. NOT evidence about locks or races: those are proven on a real
 * server in m1-publishing-postgres.test.mjs.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import {
  BASE_SQL, DESIGN_SQL, END_INSTALL, INVITATION_SQL, M1_SQL, privateDraftSuite, PROJECT_STATE_SQL, PUBLISHING_SQL, STATUS_SQL,
} from "./m1-drafts-suite.mjs";
import { publishingSuite } from "./m1-publishing-suite.mjs";

const open = async () => {
  const db = new PGlite();
  for (const sql of [...BASE_SQL, M1_SQL, PUBLISHING_SQL, INVITATION_SQL, PROJECT_STATE_SQL, DESIGN_SQL, STATUS_SQL, END_INSTALL]) await db.exec(sql);
  return {
    query: (select, parameters) => db.query(select, parameters),
    run: (statement) => db.exec(statement),
    close: () => db.close(),
  };
};

describe("publishing", () => publishingSuite(open));
describe("private drafts still behave the same with publishing added", () => privateDraftSuite(open));

/** PUB-004. The cutover needs a project without profiles; see db/m1/README.md. */
describe("04_publishing.sql refuses a database that already has profiles", () => {
  for (const is_published of [true, false]) {
    test(`with a page that is ${is_published ? "public" : "unpublished, which may have been public"}`, async () => {
      const db = new PGlite();
      try {
        for (const sql of BASE_SQL) await db.exec(sql);
        const uid = "11111111-1111-4111-8111-111111111111";
        await db.exec(`insert into auth.users (id) values ('${uid}');
          insert into public.athlete_profiles (owner_user_id, slug, bio, is_published) values ('${uid}', 'legacy', 'mine', ${is_published})`);
        await db.exec(M1_SQL);
        const state = async () => [
          (await db.query("select * from public.athlete_profiles")).rows,
          (await db.query("select count(*) as n from pg_class where relnamespace = 'public'::regnamespace")).rows,
          (await db.query("select count(*) as n from pg_proc where pronamespace in ('public'::regnamespace, 'private'::regnamespace)")).rows,
        ];
        const before = await state();
        assert.equal(before[0].length, 1);
        await assert.rejects(db.exec(PUBLISHING_SQL), { code: "55000", detail: "athlete_profiles:not-empty" });
        assert.deepEqual(await state(), before, "the profile and everything else are as they were");
      } finally {
        await db.close();
      }
    });
  }
});

/** Founder decision: anything to carry over stops it, and is left exactly as it was. */
describe("04_publishing.sql refuses anything a cutover plan would have to cover", () => {
  let db;
  before(async () => {
    db = new PGlite();
    for (const sql of [...BASE_SQL, M1_SQL]) await db.exec(sql);
  });
  after(() => db?.close());

  const ledger = "supabase_migrations.schema_migrations";
  const service = "public.athlete_profiles";
  for (const [name, found, arrange, undo] of [
    ["a photo in the old bucket", "legacy-media:not-empty",
      "insert into storage.objects (bucket_id, name) values ('athlete-media', 'x/hero/a.jpg')", "delete from storage.objects"],
    ["the published bucket already made", "media-buckets:already-exist",
      "insert into storage.buckets (id, name) values ('athlete-media-published', 'x')", "delete from storage.buckets where name = 'x'"],
    ["any other bucket named like M1's", "media-buckets:already-exist",
      "insert into storage.buckets (id, name) values ('athlete-media-old', 'x')", "delete from storage.buckets where name = 'x'"],
    ["one migration more", "migration-history:unexpected",
      `insert into ${ledger} (version) values ('20261013000001')`, `delete from ${ledger} where version = '20261013000001'`],
    ["one migration fewer", "migration-history:unexpected",
      `delete from ${ledger} where version = '20260929000001'`, `insert into ${ledger} (version) values ('20260929000001')`],
    ["an empty history", "migration-history:unexpected",
      `create table kept as table ${ledger}; delete from ${ledger}`, `insert into ${ledger} table kept; drop table kept`],
    ["no history to read", "migration-history:unexpected",
      `alter table ${ledger} rename to gone`, "alter table supabase_migrations.gone rename to schema_migrations"],
    // PUB-001. A grant the file does not know how to take away.
    ["another role that can write the live page", "test_writer:INSERT:athlete_profiles",
      `create role test_writer; grant insert on ${service} to test_writer`, "drop owned by test_writer; drop role test_writer"],
    ["a role that may write every table", "test_writer:member:pg_write_all_data",
      "create role test_writer; grant pg_write_all_data to test_writer", "drop role test_writer"],
    // PUB-001C. A default that gives every new function to someone the file does not know.
    ["a role that is given every new function", [
      "begin_publication(uuid,integer,uuid,integer,text)", "commit_publication(uuid,uuid)", "own_deletion_is_open()",
    ].map((fn) => `test_writer:EXECUTE:public.${fn}`).join(", "),
      "create role test_writer; alter default privileges in schema public grant execute on functions to test_writer",
      "drop owned by test_writer; drop role test_writer"],
    ["another role that can act as an athlete", "test_writer:member:authenticated",
      "create role test_writer bypassrls; grant authenticated to test_writer", "drop role test_writer"],
    ["another role that can become the owner",
      ["account_deletions", "athlete_participation", "athlete_profile_drafts", "athlete_profiles", "participation_events", "pilot_invites", "private.published_usernames", "published_media", "publishing_switch"]
        .map((name) => `test_writer:owner:${name}`).join(", "),
      "create role test_writer; grant postgres to test_writer", "drop role test_writer"],
    ["a login the Supabase CLI made, which belongs to nothing", "cli_login_postgres:role:present",
      "create role cli_login_postgres login", "drop role cli_login_postgres"],
  ]) {
    test(name, async () => {
      await db.exec(arrange);
      const state = async () => [
        (await db.query("select * from storage.objects")).rows, (await db.query("select * from storage.buckets")).rows,
        (await db.query("select relname, relacl::text from pg_class where relnamespace = 'public'::regnamespace order by relname")).rows,
      ];
      const before = await state();
      await assert.rejects(db.transaction((tx) => tx.exec(PUBLISHING_SQL)), { code: "55000", detail: found });
      assert.deepEqual(await state(), before);
      await db.exec(undo);
    });
  }

  test("grants to PUBLIC, and to one column, are taken away rather than left", async () => {
    await db.exec(`grant all on ${service}, public.athlete_participation to public; grant update (bio) on ${service} to service_role`);
    await db.transaction((tx) => tx.exec(PUBLISHING_SQL));
    for (const role of ["anon", "service_role"]) {
      const { rows } = await db.query(`
        select t, p from unnest(array['athlete_profiles', 'athlete_participation']) as t
        cross join unnest(array['insert', 'update', 'delete', 'truncate', 'references', 'trigger']) as p
        where has_table_privilege('${role}', 'public.' || t, p)
          or (p in ('insert', 'update', 'references') and has_any_column_privilege('${role}', 'public.' || t, p))`);
      assert.deepEqual(rows, [], role);
    }
    assert.equal((await db.query("show row_security")).rows[0].row_security, "on");
  });
});

describe("05_end_unclaimed_invitation.sql", () => {
  test("creates and replaces exactly this, grants nothing, and one trigger function has its owner's rights", () => {
    const code = INVITATION_SQL.replace(/--.*$/gm, "");
    assert.doesNotMatch(code, /^\s*grant\b/im);
    assert.doesNotMatch(code, /\bstorage\.|\b(role|policy)\b/i);
    const definers = code.split(/(?=create function )/).filter((part) => /security definer/i.test(part));
    assert.deepEqual(definers.map((part) => part.match(/^create function (\S+)\(/)[1]), ["private.shut_out_changed_address"]);
    // It never writes to Supabase's own table.
    assert.doesNotMatch(code, /\b(insert\s+into|update|delete\s+from)\s+auth\./i);
    assert.deepEqual(code.match(/\b(create|drop|alter)\b[^(;]*/gi).map((sql) => sql.trim().replace(/\s+/g, " ")), [
      "create table private.deletion_addresses",
      "create index deletion_addresses_email on private.deletion_addresses",
      "alter table private.deletion_addresses enable row level security",
      "create function private.guard_deletion_address",
      "create trigger guard_deletion_address before update or delete on private.deletion_addresses for each row execute function private.guard_deletion_address",
      "create trigger guard_deletion_address_truncate before truncate on private.deletion_addresses for each statement execute function private.guard_deletion_address",
      "create function private.address_is_shut_out",
      "alter table public.account_deletions add column address_settled_at timestamptz",
      "create function private.guard_ended_invitation",
      "create trigger guard_ended_invitation before insert or update or delete on public.pilot_invites for each row execute function private.guard_ended_invitation",
      "create function private.guard_invitations_truncate",
      "create trigger guard_invitations_truncate before truncate on public.pilot_invites for each statement execute function private.guard_invitations_truncate",
      "alter table public.pilot_invites enable always trigger guard_ended_invitation",
      "alter table public.pilot_invites enable always trigger guard_pilot_invite",
      "alter table public.pilot_invites enable always trigger guard_invitations_truncate",
      "alter table private.deletion_addresses enable always trigger guard_deletion_address",
      "alter table private.deletion_addresses enable always trigger guard_deletion_address_truncate",
      "create function private.shut_out_address",
      "create function private.end_unclaimed_invitation",
      "create function private.shut_out_changed_address",
      "create trigger shut_out_changed_address after update on auth.users for each row when",
      "create trigger shut_out_new_address after insert on auth.users for each row when",
      "create function private.settle_deletion_address",
      "drop function private.open_account_deletion",
      "create function private.open_account_deletion",
    ]);
  });
});

describe("04_publishing.sql changes nothing that was there", () => {
  let db;
  before(async () => {
    db = new PGlite();
    for (const sql of [...BASE_SQL, M1_SQL]) await db.exec(sql);
  });
  after(() => db?.close());

  test("every earlier function, policy, table and column grant is identical", async () => {
    const state = async () => {
      const list = async (sql) => (await db.query(sql)).rows.map((row) => JSON.stringify(row));
      return [
        ...await list(`select p.oid::regprocedure::text as name, pg_get_functiondef(p.oid) as body,
          p.proacl::text as acl, pg_get_userbyid(p.proowner) as owner
          from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace, 'storage'::regnamespace)`),
        ...await list("select * from pg_policies"),
        ...await list(`select c.oid::regclass::text as name, c.relacl::text as acl, c.relrowsecurity as rls
          from pg_class c where c.relkind = 'r' and c.relnamespace in ('public'::regnamespace, 'storage'::regnamespace)`),
        ...await list(`select a.attrelid::regclass::text as name, a.attname, a.attacl::text as acl, a.attnotnull, a.atttypid::regtype::text as type
          from pg_attribute a join pg_class c on c.oid = a.attrelid
          where c.relkind = 'r' and a.attnum > 0 and c.relnamespace in ('public'::regnamespace, 'storage'::regnamespace)`),
        ...await list("select rolname, rolbypassrls, rolsuper, rolcanlogin from pg_roles"),
        ...await list("select * from storage.buckets"),
      ];
    };
    const before = await state();
    await db.exec(PUBLISHING_SQL);
    const now = await state();
    // One earlier thing does change: service_role may no longer write the live page or the two
    // records of eligibility. It keeps reading them (r); m is PostgreSQL 17's maintenance
    // right, which writes no row.
    const narrowed = new Map();
    for (const item of before) {
      const { name, rls } = JSON.parse(item);
      if (rls === undefined || !["athlete_profiles", "athlete_participation", "participation_events"].includes(name)) continue;
      narrowed.set(item, item.replace("service_role=arwdDxtm/", "service_role=rm/"));
      assert.notEqual(narrowed.get(item), item);
    }
    assert.equal(narrowed.size, 3);
    for (const item of before) {
      assert.ok(now.includes(narrowed.get(item) ?? item), `changed: ${item.slice(0, 300)}`);
    }

    const expected = [...narrowed.values()];
    const added = now.filter((item) => !before.includes(item) && !expected.includes(item)).map((item) => JSON.parse(item));
    assert.deepEqual(added.filter((row) => row.body).map((row) => row.name).toSorted(), [
      "begin_publication(uuid,integer,uuid,integer,text)",
      "commit_publication(uuid,uuid)",
      "own_deletion_is_open()",
      "private.count_profile_revision()",
      "private.guard_published_username()",
      "private.guard_username_reservation()",
      "private.has_visible_character(text)",
      "private.publication_lifetime()",
      "private.require_free_username(uuid,text)",
      "private.require_no_unexpected_access()",
      "private.require_publishable(athlete_profile_drafts,athlete_profiles)",
      "private.require_unexpired_publication()",
      "private.section_is_hidden(jsonb,text)",
      "private.set_publishing(boolean)",
      "private.unexpected_callers()",
      "private.unexpected_writers()",
    ]);
    assert.deepEqual(added.filter((row) => row.rolname || row.policyname || row.bucket_id), []);
    assert.deepEqual(
      added.filter((row) => row.attname && row.name === "athlete_profiles").map((row) => row.attname).toSorted(),
      ["design_settings", "design_settings_version", "hero_source_path", "hero_source_sha256", "published_at", "revision"]
    );
  });

  test("the text keeps the rules that running it cannot show", () => {
    const code = PUBLISHING_SQL.replace(/--.*$/gm, "");
    // At the start of a line: the word also appears inside a function's comment.
    const grants = code.match(/^\s*grant\b[^;]*;/gim).map((sql) => sql.trim().replace(/\s+/g, " "));
    assert.deepEqual(grants, [
      "grant execute on function public.begin_publication(uuid, integer, uuid, integer, text) to authenticated;",
      "grant execute on function public.own_deletion_is_open() to authenticated;",
    ]);
    for (const forbidden of [
      /\bcreate\s+(or\s+replace|role|user|policy)\b/i, /\balter\s+(role|policy|function)\b/i,
      /\bdrop\b/i, /\bset\s+role\b/i, /\bexecute\s+(format|')/i, /(?<!from )storage\.buckets/i,
      /(?<!from )supabase_migrations\.schema_migrations(?!')/i,
      /\b(insert|update|delete)\b[^;]*\bstorage\./i, /athlete-media-drafts/i,
    ]) {
      assert.doesNotMatch(code, forbidden, String(forbidden));
    }
    // The live row is written once, in one place: a second write there risks a deadlock.
    assert.equal(code.match(/update public\.athlete_profiles\b/g).length, 1);
    assert.equal(code.match(/\bpublished_at = /g).length, 1);
    // Lock order, and eligibility refused before the draft and live rows are locked.
    for (const [name, owner] of [
      ["begin_publication", ["require_eligible_owner()", "d.owner_user_id = v_owner for update", "p.owner_user_id = v_owner for update"]],
      ["commit_publication", ["lock_owner(p_owner)", "owner_eligible(p_owner)", "d.owner_user_id = p_owner for update", "p.owner_user_id = p_owner for update"]],
    ]) {
      const body = code.slice(code.indexOf(`create function public.${name}(`)).split("$$")[1];
      const order = ["publishing_switch s where s.id for share", ...owner].map((text) => body.indexOf(text));
      assert.ok(order.every((at) => at > 0), name);
      assert.deepEqual(order, order.toSorted((a, b) => a - b), name);
    }
  });
});
