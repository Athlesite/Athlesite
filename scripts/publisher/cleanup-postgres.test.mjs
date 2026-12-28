/**
 * Cleanup on a real PostgreSQL 17 server: the same behavior, its races with publishing, and what the publisher's role can and cannot do.
 * Runs as m1-publishing-postgres.test.mjs does. Local or CI only: nothing here is evidence for a hosted gate.
 */
import { after, afterEach, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { runCleanup } from "../../services/publisher/cleanup.mts";
import { noLog } from "../../services/publisher/log.mts";
import { createPlatform } from "../../services/publisher/platform.mts";
import { RUN_POSTGRES_TESTS, startPostgres } from "../postgres-container.mjs";
import { BASE_SQL, CLEANUP_SQL, DESIGN_SQL, INVITATION_SQL, M1_SQL, PROJECT_STATE_SQL, PUBLISHING_SQL, STATUS_SQL } from "../m1-drafts-suite.mjs";
import { cleanupSuite } from "./cleanup-suite.mjs";
import { PUBLISHED_BUCKET, PUBLISHER_FUNCTIONS, PUBLISHER_ROLE } from "./local-platform.mjs";
import { openWorld, program, sleep, until } from "./world.mjs";

const skip = RUN_POSTGRES_TESTS ? false : "needs PostgreSQL 17; set ATHLESITE_POSTGRES_TESTS=1";

describe("cleanup of published photos, on PostgreSQL 17", { skip }, () => cleanupSuite({ postgres: true }));

describe("cleanup while something is under way", { skip }, () => {
  let w, url, platform;
  before(async () => {
    w = await openWorld();
    ({ url } = await w.startPublisher());
    const { PUBLISHER_API_URL: apiUrl, PUBLISHER_API_KEY: apiKey, PUBLISHER_ROLE_KEY: roleKey } = w.backend.publisherEnv;
    platform = createPlatform({ apiUrl, apiKey, roleKey });
    await w.setCleanup(true, "0 seconds");
  });
  after(() => w?.close());
  afterEach(() => w.clearHooks());
  const sweep = () => runCleanup({ platform, mode: "delete", log: noLog });
  const waits = (session, pid) => until("one waits for the other", async () => (await session.query(`select count(*)::int as n from pg_stat_activity a where ${pid} = any(pg_blocking_pids(a.pid))`)).rows[0].n > 0);

  /** An attempt with its copy, and a connection that has committed it but not ended yet. */
  async function committing() {
    const who = await w.athlete({ bio: "Reviewed" });
    const five = await w.review(who);
    const { json: record } = await w.rpc(who, "begin_publication", five);
    w.backend.publishedObjects.set(record.destination_path, { bytes: who.bytes, type: "image/png" });
    await w.db.query("insert into storage.objects (bucket_id, name) values ($1, $2)", [PUBLISHED_BUCKET, record.destination_path]);
    const [publisher, watcher] = [w.db.connect(), w.db.connect()];
    const { pid } = (await publisher.query("select pg_backend_pid() as pid")).rows[0];
    return { who, five, record, publisher, watcher, pid, commit: `select public.commit_publication('${record.publication_id}', '${who.uid}')`, done: () => Promise.all([publisher.close(), watcher.close()]) };
  }

  test("a commit passed its last check and has not ended when its time runs out: cleanup waits, and the photo stays", async () => {
    const c = await committing();
    await w.db.query("update public.published_media set expires_at = clock_timestamp() + interval '700 milliseconds' where id = $1", [c.record.publication_id]);
    await c.publisher.run("begin");
    await c.publisher.run(c.commit);
    await c.publisher.run("set constraints all immediate");
    await sleep(800);
    const swept = sweep();
    await waits(c.watcher, c.pid);
    await c.publisher.run("commit");
    await swept;
    assert.deepEqual(await w.states(c.who), ["live"]);
    await w.sound(c.who, ["Reviewed"]);
    await c.done();
  });

  test("that commit is undone instead: cleanup then gives the attempt up, and it can never be published", async () => {
    const c = await committing();
    await c.publisher.run("begin");
    await c.publisher.run(c.commit);
    await w.db.connect().run("select 1");
    const swept = sweep();
    // Not expired, so an account with nothing to do: cleanup does not even wait for it.
    await swept;
    await c.publisher.run("rollback");
    await w.expire(c.who);
    await sweep();
    assert.deepEqual([await w.states(c.who), w.copies(c.who)], [["abandoned"], []]);
    await assert.rejects(c.publisher.run(c.commit), { code: "PT409", detail: "abandoned" });
    assert.equal(await w.page(c.who.slug), null);
    await c.done();
  });

  test("cleanup is giving an attempt up when its commit arrives: the commit waits, is refused, and nothing is public", async () => {
    const c = await committing();
    await w.expire(c.who);
    const { pid } = (await c.watcher.query("select pg_backend_pid() as pid")).rows[0];
    await c.watcher.run("begin");
    await c.watcher.run(`select public.sweep_list('${c.who.uid}')`);
    const refused = assert.rejects(c.publisher.run(c.commit), { code: "PT409", detail: "abandoned" });
    await waits(w.db, pid);
    await c.watcher.run("commit");
    await refused;
    assert.equal(await w.page(c.who.slug), null);
    await c.done();
  });

  test("the page is taken down while cleanup looks at it: one waits for the other, and nothing locks up", async () => {
    const who = await w.athlete();
    await w.publish(url, who, await w.review(who));
    const looking = w.db.connect();
    const { pid } = (await looking.query("select pg_backend_pid() as pid")).rows[0];
    await looking.run("begin");
    await looking.run(`select public.sweep_list('${who.uid}')`);
    const down = w.rpc(who, "unpublish_own_profile");
    await waits(w.db, pid);
    await looking.run("commit");
    assert.equal((await down).json, true);
    await sweep();
    assert.deepEqual(w.copies(who), []);
    await looking.close();
  });

  test("cleanup without rest, with no waiting time, while athletes publish, change photos, take down and are recovered: every page keeps its photo", async () => {
    let over = false;
    let [runs, deleted] = [0, 0];
    const sweeping = Promise.all([0, 1].map(async () => { while (!over) { const r = await sweep(); runs += 1; deleted += r.deleted; } }));
    const seen = {};
    await Promise.all(Array.from({ length: 6 }, async (_, n) => {
      const who = await w.athlete({ bio: `${n}.0` });
      const bios = [`${n}.0`];
      for (let round = 1; round <= 7; round += 1) {
        const five = await w.review(who);
        const [first] = await Promise.all([w.publish(url, who, five), round % 3 === 0 ? w.publish(url, who, five) : null]);
        const { json } = first.json.outcome === "unknown" ? await w.check(url, who, five) : first;
        seen[json.outcome] = (seen[json.outcome] ?? 0) + 1;
        await w.sound(who, bios);
        if ((n + round) % 4 === 0) await w.rpc(who, "unpublish_own_profile");
        bios.push(`${n}.${round}`);
        await w.save(who, { bio: `${n}.${round}` });
        // The photo a visitor sees until then is the one before, so it is looked at with the bytes of that one.
        const shown = who.bytes;
        const page = await w.page(who.slug);
        if (page?.profile.hero_photo_path) assert.deepEqual(await w.visitorPhoto(page.profile.hero_photo_path), shown);
        if (round % 2) await w.newPhoto(who);
      }
      return who;
    }));
    over = true;
    await sweeping;
    assert.equal(seen.published, 42, JSON.stringify(seen));
    assert.ok(runs > 2 && deleted > 10, `${runs} runs deleted ${deleted}`);
    await sweep();
    // What is left is exactly what pages show.
    const { rows } = await w.db.query("select hero_photo_path as path from public.athlete_profiles where is_published and hero_photo_path is not null");
    assert.deepEqual([...w.backend.publishedObjects.keys()].sort(), rows.map((r) => r.path).sort());
  });
});

describe("the publisher's role, through the Data API's own login", { skip }, () => {
  let w, session, who;
  before(async () => {
    w = await openWorld({ publisher: true });
    who = await w.athlete();
    session = w.db.connect(w.db.login);
    await session.run(`set role ${PUBLISHER_ROLE}`);
  });
  after(async () => { await session?.close(); await w?.close(); });

  test("exactly nine functions, no table of ours, and nothing it is or can become", async () => {
    const { rows } = await w.db.query(`select n.nspname || '.' || p.proname || '(' || replace(oidvectortypes(p.proargtypes), ', ', ',') || ')' as name
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private') and has_function_privilege($1, p.oid, 'execute')
        -- Nobody can call a trigger's function: set_updated_at() has been open to everyone since the first migration.
        and p.prorettype <> 'trigger'::regtype order by 1`, [PUBLISHER_ROLE]);
    assert.deepEqual(rows.map((r) => r.name), PUBLISHER_FUNCTIONS);
    const tables = (await w.db.query(`select n.nspname || '.' || c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public', 'private', 'auth', 'storage', 'supabase_migrations') and c.relkind in ('r', 'v', 'm', 'p')
        and (has_table_privilege($1, c.oid, 'select, insert, update, delete, truncate, references, trigger') or has_any_column_privilege($1, c.oid, 'select, insert, update, references'))`, [PUBLISHER_ROLE])).rows;
    assert.deepEqual(tables.map((r) => r.name), ["storage.objects"]);
    assert.deepEqual(await w.one("select rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin, rolreplication, rolbypassrls, (select count(*)::int from pg_auth_members m where m.member = r.oid) as memberships from pg_roles r where rolname = $1", [PUBLISHER_ROLE]),
      { rolsuper: false, rolinherit: false, rolcreaterole: false, rolcreatedb: false, rolcanlogin: false, rolreplication: false, rolbypassrls: false, memberships: 0 });
    assert.equal((await w.one("select has_schema_privilege($1, 'private', 'usage') as p", [PUBLISHER_ROLE])).p, false);
  });

  test("tried, and refused by the database: reading, writing, acting as an athlete, the founders' functions, becoming more", async () => {
    const five = await w.review(who);
    const begin = `select public.begin_publication('${five.p_draft_id}', 1, '${five.p_live_id}', 1, null)`;
    const attempts = [
      "select 1 from public.athlete_profiles", "select 1 from public.athlete_profile_drafts", "select 1 from public.published_media", "select 1 from public.pilot_invites",
      "select 1 from auth.users", "select 1 from private.media_cleanup", "select 1 from private.published_usernames",
      `update public.athlete_profiles set is_published = true where owner_user_id = '${who.uid}'`, "insert into public.published_media default values", "delete from public.athlete_profile_drafts",
      "update public.publishing_switch set enabled = true", "truncate public.athlete_profiles", "update storage.objects set name = 'x'", "insert into storage.buckets (id) values ('x')",
      begin, "select private.set_publishing(true)", "select private.set_media_cleanup(true, interval '0', interval '0', interval '0', null)", `select private.open_account_deletion('${who.uid}')`, "select public.unpublish_own_profile()",
      "create table public.mine (id int)", "create function public.mine() returns int language sql as 'select 1'", `grant ${PUBLISHER_ROLE} to anon`, "alter table public.athlete_profiles disable trigger all",
    ];
    for (const attempt of attempts) await assert.rejects(session.run(attempt), { code: "42501" }, attempt);
    // And the login it comes through may become three roles and no other.
    const login = w.db.connect(w.db.login);
    for (const role of ["postgres", "service_role"]) await assert.rejects(login.run(`set role ${role}`), { code: "42501" });
    await assert.rejects(login.run("select public.commit_publication(null, null)"), { code: "42501" }, "it has no right of its own");
    await login.close();
  });

  test("in Storage: it stores at the place of an open attempt only, sees and deletes nothing that is needed, and changes nothing", async () => {
    const put = (name, bucket = PUBLISHED_BUCKET) => session.run(`insert into storage.objects (bucket_id, name) values ('${bucket}', '${name}')`);
    const { json: record } = await w.rpc(who, "begin_publication", await w.review(who));
    const path = record.destination_path;
    for (const [name, bucket] of [[`${who.uid}/hero/${"0".repeat(32)}.png`], [path.toUpperCase()], [record.source_path], [path, "athlete-media-drafts"], [path, "athlete-media"]]) await assert.rejects(put(name, bucket), { code: "42501" }, `${bucket} ${name}`);
    await put(path);
    await assert.rejects(put(path), { code: "23505" }, "never over it");
    const count = async (sql) => (await session.query(sql)).rows[0].n;
    assert.equal(await count("select count(*)::int as n from storage.objects"), 0, "not even its own copy, and no list");
    await session.run(`delete from storage.objects where name = '${path}'`);
    assert.equal((await w.one("select count(*)::int as n from storage.objects where name = $1", [path])).n, 1, "still there");
    // Closed: the place of an attempt that expired, was switched off, or whose athlete may not publish any more.
    for (const close of [
      (a) => w.expire(a),
      async () => { await w.backend.switchPublishing(false); await w.backend.switchPublishing(true); },
      (a) => w.db.query("select private.revoke_pilot_invite($1)", [a.email]),
    ]) {
      const other = await w.athlete();
      const { json } = await w.rpc(other, "begin_publication", await w.review(other));
      await close(other);
      await assert.rejects(put(json.destination_path), { code: "42501" });
    }
  });

  // F2 of the review: what was granted beside the tables that the program tried went unnoticed.
  test("the database names every right too many and every one missing, and nothing else", async () => {
    const problems = async () => (await session.query("select to_jsonb(public.publisher_access_problems()) as p")).rows[0].p;
    assert.deepEqual(await problems(), []);
    const R = PUBLISHER_ROLE;
    const [STORE, SEE, DELETE] = ["Publisher stores the photo of an open attempt", "Publisher sees a photo it may delete", "Publisher deletes a photo nobody needs"];
    const granted = (what, on) => [`grant ${what} on ${on} to ${R}`, `revoke ${what} on ${on} from ${R}`];
    const missing = (what, on) => [`revoke ${what} on ${on} from ${R}`, `grant ${what} on ${on} to ${R}`];
    const policy = (command, rule) => [`create policy "Other" on storage.objects ${command} ${rule}`, `drop policy "Other" on storage.objects`];
    const cases = [
      // Too many: on tables, columns, views, sequences, functions, schemas and the database.
      ...["select", "insert", "update", "delete", "truncate", "references", "trigger", "maintain"].map((right) => [...granted(right, "public.athlete_profiles"), new RegExp(`not expected: ${right.toUpperCase()}:public\\.athlete_profiles$`)]),
      [...granted("insert, update, delete", "public.publishing_switch"), /UPDATE:public\.publishing_switch/],
      [...granted("select", "public.participation_events"), /SELECT:public\.participation_events/],
      [...granted("select (slug)", "public.athlete_profiles"), /SELECT:public\.athlete_profiles\.slug/],
      [...granted("select", "private.media_cleanup"), /SELECT:private\.media_cleanup/],
      [...granted("select", "auth.users"), /SELECT:auth\.users/],
      [...granted("update", "storage.objects"), /UPDATE:storage\.objects/],
      [...granted("select", "storage.buckets"), /SELECT:storage\.buckets/],
      [...granted("usage", "sequence private.media_cleanup_log_id_seq"), /USAGE:private\.media_cleanup_log_id_seq/],
      [...granted("usage", "schema private"), /USAGE:schema private/],
      [...granted("create", "schema public"), /CREATE:schema public/],
      [...granted("create", "database postgres"), /CREATE:this database/],
      [...granted("execute", "function private.set_publishing(boolean)"), /EXECUTE:private\.set_publishing/],
      [...granted("execute", "function public.begin_publication(uuid,integer,uuid,integer,text)"), /EXECUTE:public\.begin_publication/],
      // Through everyone.
      ["grant select on public.athlete_profile_drafts to public", "revoke select on public.athlete_profile_drafts from public", /SELECT:public\.athlete_profile_drafts/],
      ["grant update (bio) on public.athlete_profile_drafts to public", "revoke update (bio) on public.athlete_profile_drafts from public", /UPDATE:public\.athlete_profile_drafts\.bio/],
      ["create function public.other() returns int language sql as 'select 1'", "drop function public.other()", /EXECUTE:public\.other\(\)/],
      ["create table public.other (x int); grant select on public.other to public", "drop table public.other", /SELECT:public\.other/],
      // What the role is, belongs to and owns.
      ...["bypassrls", "superuser", "createrole", "createdb", "login", "replication"].map((is) => [`alter role ${R} ${is}`, `alter role ${R} no${is}`, /not expected: the role is /]),
      ...["authenticated", "service_role", "pg_read_all_data", "authenticated:with inherit false, set true"].map((of) => { const [role, how = ""] = of.split(":"); return [`grant ${role} to ${R} ${how}`, `revoke ${role} from ${R}`, new RegExp(`the role belongs to ${role}`)]; }),
      [`grant ${R} to anon`, `revoke ${R} from anon`, /anon can become the role/],
      [`grant ${R} to authenticator with admin option`, `revoke admin option for ${R} from authenticator`, /authenticator can become the role and hand it out/],
      [`create table storage.other (x int); alter table storage.other owner to ${R}`, "drop table storage.other", /the role owns pg_class/],
      [`alter default privileges in schema public grant select on tables to ${R}`, `alter default privileges in schema public revoke select on tables from ${R}`, /later grants: SELECT/],
      // Storage's rules: another one that opens, for it or for everyone, one that says more, or none at all.
      [...policy("for select", "to public using (true)"), /not expected: policy SELECT using true/],
      [...policy("for all", `to ${R} using (true)`), /not expected: policy ALL using true/],
      [`alter policy "${DELETE}" on storage.objects using (bucket_id = '${PUBLISHED_BUCKET}')`, `alter policy "${DELETE}" on storage.objects using (bucket_id = '${PUBLISHED_BUCKET}' and (select public.publisher_may_delete(name)))`, /not expected: policy DELETE using \(bucket_id/],
      ["alter table storage.objects disable row level security", "alter table storage.objects enable row level security", /missing: row-level security on storage\.objects/],
      // Handing on, for a needed right of each kind. The publisher could otherwise let every visitor commit.
      ...["function public.commit_publication(uuid,uuid)", "storage.objects", "schema storage"].map((on) => { const what = on.startsWith("function") ? "execute" : on.startsWith("schema") ? "usage" : "delete"; return [`grant ${what} on ${on} to ${R} with grant option`, `revoke grant option for ${what} on ${on} from ${R}`, new RegExp(`it may hand on ${what.toUpperCase()}:`)]; }),
      // What only this role may do, open to everyone.
      ["grant execute on function public.commit_publication(uuid,uuid) to public", "revoke execute on function public.commit_publication(uuid,uuid) from public", /EXECUTE:public\.commit_publication\(uuid,uuid\) by everyone/],
      ["grant delete on storage.objects to public", "revoke delete on storage.objects from public", /DELETE:storage\.objects by everyone/],
      // Any other kind of object, by name: password hashes, the server's files, switching triggers off, and what holds or fetches data.
      [...granted("select", "pg_catalog.pg_authid"), /a right on table pg_authid/],
      [...granted("select (rolpassword)", "pg_catalog.pg_authid"), /a right on column rolpassword of table pg_authid/],
      [...granted("execute", "function pg_catalog.pg_read_file(text)"), /a right on function pg_read_file\(text\)/],
      [...granted("set", "parameter session_replication_role"), /a right on parameter session_replication_role/],
      [...granted("create", "tablespace pg_default"), /a right on tablespace pg_default/],
      [...granted("temporary", "database postgres"), /a right on database postgres/],
      [...granted("usage", "language sql"), /a right on language sql/],
      [`select lo_create(4242); grant select on large object 4242 to ${R}`, "select lo_unlink(4242)", /a right on large object 4242/],
      [`create foreign data wrapper other; grant usage on foreign data wrapper other to ${R}`, "drop foreign data wrapper other", /a right on foreign-data wrapper other/],
      // A function in Storage's schema that is not Storage's and runs with its owner's rights.
      ["create function storage.other() returns bigint language sql security definer as 'select count(*) from public.athlete_profile_drafts'", "drop function storage.other()", /EXECUTE:storage\.other\(\) by everyone/],
      // A rule that closes: it would start and could then not store, look or delete.
      ...[["insert", "with check"], ["select", "using"], ["delete", "using"]].map(([command, how]) => [...policy(`as restrictive for ${command}`, `to ${R} ${how} (false)`), new RegExp(`not expected: restrictive policy ${command.toUpperCase()} ${how} false`)]),
      [...policy("as restrictive for all", "to public using (bucket_id <> 'athlete-media-published')"), /not expected: restrictive policy ALL/],
      [...policy("as restrictive for all", "to public using (bucket_id <> 'other') with check (bucket_id <> 'athlete-media-published')"), /not expected: restrictive policy ALL/],
      [...policy("as restrictive for delete", "to public using (bucket_id <> 'other' and false)"), /not expected: restrictive policy DELETE/],
      // Too few.
      ...PUBLISHER_FUNCTIONS.filter((f) => !f.includes("access_problems")).map((f) => [...missing("execute", `function ${f}`), new RegExp(`missing: EXECUTE:${f.replace(/[().]/g, "\\$&")}`)]),
      ...["select", "insert", "delete"].map((right) => [...missing(right, "storage.objects"), new RegExp(`missing: ${right.toUpperCase()}:storage\\.objects`)]),
      [...missing("usage", "schema storage"), /missing: USAGE:schema storage/],
      ...[[STORE, "insert", "with check", "insert"], [SEE, "select", "using", "delete"], [DELETE, "delete", "using", "delete"]].map(([name, command, how, may]) => [
        `drop policy "${name}" on storage.objects`,
        `create policy "${name}" on storage.objects for ${command} to ${R} ${how} (bucket_id = '${PUBLISHED_BUCKET}' and (select public.publisher_may_${may}(name)))`, new RegExp(`missing: policy ${command.toUpperCase()}`)]),
    ];
    for (const [change, back, why] of cases) {
      await w.db.exec(change);
      try {
        const found = await problems();
        assert.ok(found.some((p) => why.test(p)), `${change}: ${JSON.stringify(found)}`);
      } finally { await w.db.exec(back); }
      assert.deepEqual(await problems(), [], back);
    }
    // No alarm: a rule for athletes only, the planned rollback of the draft bucket, a function of Storage's own, and what PostgreSQL lets everyone do.
    const rollback = readFileSync("docs/proposals/h1-d/m1b-r.sql", "utf8").match(/create policy "M1b-R draft bucket closed"[^;]+;/)[0];
    for (const [change, back] of [
      policy("as restrictive for insert", "to authenticated with check (false)"),
      [rollback, 'drop policy "M1b-R draft bucket closed" on storage.objects'],
      ["create role supabase_storage_admin; create function storage.other() returns int language sql security definer as 'select 1'; alter function storage.other() owner to supabase_storage_admin", "drop function storage.other(); drop role supabase_storage_admin"],
    ]) {
      await w.db.exec(change);
      try { assert.deepEqual(await problems(), [], change); } finally { await w.db.exec(back); }
    }
    assert.ok((await session.query("select count(*)::int as n from pg_catalog.pg_proc p where p.pronamespace = 'pg_catalog'::regnamespace and has_function_privilege(p.oid, 'execute')")).rows[0].n > 1000);
  });

  // F1 of the review: with these settings the proxy read the publisher's key.
  test("no proxy ever hears of the publisher: it does not start when Node is set to use one, and the usual names for one change nothing", async () => {
    const heard = [];
    const proxy = createServer((q, r) => { heard.push(q.url); r.writeHead(502).end(); });
    proxy.on("connect", (q, socket) => { heard.push(q.url); socket.destroy(); });
    await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const at = `http://127.0.0.1:${proxy.address().port}`;
    const names = Object.fromEntries(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "npm_config_proxy"].map((name) => [name, at]));
    for (const switched of [{ NODE_USE_ENV_PROXY: "1" }, { NODE_OPTIONS: "--use-env-proxy" }]) {
      for (const command of ["serve", "cleanup"]) {
        const p = program(command, { ...w.backend.publisherEnv, ...names, ...switched });
        assert.equal(await p.ended, 1);
        assert.deepEqual([p.events().at(-1).event, /proxy/.test(p.events().at(-1).reason), p.output().includes(w.backend.publisherEnv.PUBLISHER_ROLE_KEY)], ["not-started", true, false]);
      }
    }
    // The names alone: everything goes the direct way.
    const { url } = await w.startPublisher(names);
    const other = await w.athlete();
    assert.equal((await w.publish(url, other, await w.review(other))).json.outcome, "published");
    assert.equal((await w.cleanup(names)).code, 0);
    assert.deepEqual(heard, []);
    proxy.closeAllConnections();
    proxy.close();
  });

  test("the program does not start with a key that may do more, or less", async () => {
    const start = async () => { const p = program("serve", w.backend.publisherEnv); await until("it says something", () => p.events().length > 0); const event = p.events().at(-1); if (event.event === "listening") await p.kill(); return [await p.ended, event]; };
    const cases = [
      [`grant insert, update, delete on public.athlete_profiles, public.publishing_switch to ${PUBLISHER_ROLE}`, `revoke insert, update, delete on public.athlete_profiles, public.publishing_switch from ${PUBLISHER_ROLE}`, /not expected: UPDATE:public\.athlete_profiles/],
      [`alter role ${PUBLISHER_ROLE} bypassrls`, `alter role ${PUBLISHER_ROLE} nobypassrls`, /exempt from row-level security/],
      [`revoke execute on function public.commit_publication(uuid,uuid), public.publisher_may_insert(text) from ${PUBLISHER_ROLE}`, `grant execute on function public.commit_publication(uuid,uuid), public.publisher_may_insert(text) to ${PUBLISHER_ROLE}`, /missing: EXECUTE:public\.commit_publication/],
      [`grant execute on function public.commit_publication(uuid,uuid) to ${PUBLISHER_ROLE} with grant option`, `revoke grant option for execute on function public.commit_publication(uuid,uuid) from ${PUBLISHER_ROLE}`, /may hand on EXECUTE:public\.commit_publication/],
      ["grant execute on function public.commit_publication(uuid,uuid) to public", "revoke execute on function public.commit_publication(uuid,uuid) from public", /commit_publication\(uuid,uuid\) by everyone/],
      [`grant select on pg_catalog.pg_authid to ${PUBLISHER_ROLE}`, `revoke select on pg_catalog.pg_authid from ${PUBLISHER_ROLE}`, /a right on table pg_authid/],
      [`grant set on parameter session_replication_role to ${PUBLISHER_ROLE}`, `revoke set on parameter session_replication_role from ${PUBLISHER_ROLE}`, /a right on parameter/],
      [`create policy "Other" on storage.objects as restrictive for insert to ${PUBLISHER_ROLE} with check (false)`, 'drop policy "Other" on storage.objects', /restrictive policy INSERT/],
      ["create function storage.other() returns bigint language sql security definer as 'select count(*) from public.athlete_profile_drafts'", "drop function storage.other()", /EXECUTE:storage\.other/],
      [`revoke execute on function public.publisher_access_problems() from ${PUBLISHER_ROLE}`, `grant execute on function public.publisher_access_problems() to ${PUBLISHER_ROLE}`, /may not ask what it may do/],
      [`grant select on public.athlete_profiles to ${PUBLISHER_ROLE}`, `revoke select on public.athlete_profiles from ${PUBLISHER_ROLE}`, /not refused the table athlete_profiles/],
      [`grant authenticated to ${PUBLISHER_ROLE} with inherit true`, `revoke authenticated from ${PUBLISHER_ROLE}`, /not refused/],
      [`revoke execute on function public.publication_status(uuid,uuid,integer,uuid,integer,text) from ${PUBLISHER_ROLE}`, `grant execute on function public.publication_status(uuid,uuid,integer,uuid,integer,text) to ${PUBLISHER_ROLE}`, /may not ask publication_status/],
    ];
    for (const [change, back, why] of cases) {
      await w.db.query(change);
      try {
        const [code, event] = await start();
        assert.deepEqual([code, event.event], [1, "not-started"]);
        assert.match(event.reason, why);
      } finally { await w.db.query(back); }
    }
    // As it should be: it starts, publishes the photo and cleans up.
    const { url } = await w.startPublisher();
    const athlete = await w.athlete();
    const first = await w.publish(url, athlete, await w.review(athlete));
    assert.deepEqual(first.json, { outcome: "published", still_published: true });
    await w.sound(athlete, [(await w.draftOf(athlete)).bio]);
    await w.rpc(athlete, "unpublish_own_profile");
    await w.setCleanup(true, "0 seconds");
    try { assert.deepEqual([(await w.cleanup({ PUBLISHER_CLEANUP: "delete" })).code, w.copies(athlete)], [0, []]); } finally { await w.setCleanup(false); }
  });

  test("the audit of 04 still names it, so publishing cannot be switched on around the founders", async () => {
    await assert.rejects(w.db.query("select private.set_publishing(true)"), (error) => error.code === "55000" && error.detail.includes(`${PUBLISHER_ROLE}:EXECUTE:public.commit_publication`));
  });
});

// F7 of the review: such an owner saw no photo at all, so each one looked deleted, and its record was closed.
describe("an owner of the functions from whom Storage's rules hide the photos", { skip }, () => {
  const OWNER_SQL = (bypass) => `create role migration_owner nologin nosuperuser createrole ${bypass ? "bypassrls" : ""};
    create role storage_owner nologin; create role authenticator nologin noinherit; grant anon, authenticated, service_role to authenticator;
    grant create on database postgres to migration_owner; grant create, usage on schema public to migration_owner;
    grant usage on schema auth, storage, supabase_migrations to migration_owner; grant select on supabase_migrations.schema_migrations to migration_owner;
    grant select, references, trigger on auth.users to migration_owner;
    alter table storage.buckets owner to migration_owner; alter table storage.objects owner to migration_owner;`;
  const TO_STORAGE = "alter table storage.objects enable row level security; alter table storage.objects owner to storage_owner; grant select, insert, update, delete on storage.objects to migration_owner; grant usage on schema storage to storage_owner;";
  const [uid, id] = ["11111111-1111-4111-8111-111111111111", "33333333-3333-4333-8333-333333333333"];
  const path = `${uid}/hero/${"a1".repeat(16)}.png`;

  async function server(bypass, work) {
    const s = await startPostgres();
    let session;
    try {
      const [platform, ...migrations] = BASE_SQL;
      for (const sql of [platform, OWNER_SQL(bypass)]) s.load(sql);
      const install = (sql) => s.load(`set local role migration_owner;\n${sql}`);
      for (const sql of [...migrations, M1_SQL, PUBLISHING_SQL, INVITATION_SQL, PROJECT_STATE_SQL, DESIGN_SQL, STATUS_SQL]) install(sql);
      session = s.connect();
      await work({ s, session, install });
    } finally { await session?.close(); s.stop(); }
  }
  const record = `insert into public.published_media (id, owner_user_id, source_path, sha256, destination_path, draft_id, draft_revision, live_id, live_revision_at_begin, generation, state, live_revision_committed, expires_at, ended_at)
    values ('${id}', '${uid}', 'x', '${"a".repeat(64)}', '${path}', gen_random_uuid(), 1, gen_random_uuid(), 1, 1, 'retired', 2, now() - interval '1 day', now() - interval '1 day')`;

  test("09 does not install where that is so", async () => {
    await server(false, async ({ s, session, install }) => {
      s.load(TO_STORAGE);
      assert.throws(() => install(CLEANUP_SQL), /row-level security policy for table "objects"/);
      assert.equal((await session.query("select to_regprocedure('public.sweep_mark(uuid)') as f")).rows[0].f, null, "and nothing of it stays");
    });
  });

  test("where it becomes so later, every look is an error, nothing is closed, and nothing is offered", async () => {
    await server(false, async ({ s, session, install }) => {
      install(CLEANUP_SQL);
      await session.run(`insert into storage.objects (bucket_id, name) values ('${PUBLISHED_BUCKET}', '${path}')`);
      await session.run(record);
      await session.run("do $$ begin perform private.set_media_cleanup(true, interval '0', interval '0', interval '0', interval '0'); end $$");
      s.load(TO_STORAGE);
      const calls = [`public.sweep_mark('${id}')`, `public.sweep_list('${uid}')`, `public.sweep_report('${uid}')`, "public.sweep_owners(null, 10)"];
      for (const call of calls) await assert.rejects(session.run(`select ${call}`), { code: "42501" }, call);
      assert.deepEqual((await session.query("select state, (select count(*)::int from private.media_cleanup_log) as lines, (select count(*)::int from storage.objects) as there from public.published_media")).rows, [{ state: "retired", lines: 0, there: 1 }]);
    });
  });

  test("an owner that Storage's rules do not bind sees the photo, and closes the record only once it is gone", async () => {
    await server(true, async ({ s, session, install }) => {
      s.load(TO_STORAGE);
      install(CLEANUP_SQL);
      await session.run(`insert into storage.objects (bucket_id, name) values ('${PUBLISHED_BUCKET}', '${path}')`);
      await session.run(record);
      await session.run("do $$ begin perform private.set_media_cleanup(true, interval '0', interval '0', interval '0', interval '0'); end $$");
      const mark = async () => { await session.run(`create temp table if not exists said (r text)`); await session.run("truncate said"); await session.run(`insert into said select public.sweep_mark('${id}')`); return (await session.query("select r from said")).rows[0].r; };
      assert.equal(await mark(), "present");
      await session.run("delete from storage.objects");
      assert.equal(await mark(), "purged");
    });
  });
});
