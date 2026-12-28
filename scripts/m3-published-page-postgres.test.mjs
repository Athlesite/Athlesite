/**
 * db/m3/01_published_page.sql on a real PostgreSQL 17 server: the same behavior, then what a visitor reads while an
 * athlete publishes again, from two real sessions. PGlite has one connection and cannot show it.
 *
 * Runs as m1-publishing-postgres.test.mjs does. Local or CI only: nothing here is evidence for a hosted gate.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_DESIGN } from "../db/m1/draft-fields.cases.mjs";
import { actor } from "./m1-drafts-suite.mjs";
import { publishCalls, publisher } from "./m1-publishing-suite.mjs";
import { M1_COMPLETE, M3_SQL } from "./m3-files.mjs";
import { pageOf, publishedPageSuite } from "./m3-published-page-suite.mjs";
import { RUN_POSTGRES_TESTS, startPostgres } from "./postgres-container.mjs";

const skip = RUN_POSTGRES_TESTS ? false : "needs PostgreSQL 17; set ATHLESITE_POSTGRES_TESTS=1";
const start = async () => {
  const server = await startPostgres();
  try {
    for (const sql of [...M1_COMPLETE, ...M3_SQL]) server.load(sql);
    return server;
  } catch (error) {
    server.stop();
    throw error;
  }
};
const plain = (session) => ({ query: (select, parameters) => session.query(select, parameters), run: (sql) => session.run(sql) });

describe("the published page on PostgreSQL 17", { skip }, () => publishedPageSuite(async () => {
  const server = await start();
  const session = server.connect();
  return { ...plain(session), close: async () => { await session.close(); server.stop(); } };
}));

// Hosted, the files are applied by a role that is not a superuser, so nothing may rest on being one. The role is this test's own
// approximation, as in m1-publishing-postgres.test.mjs.
describe("with an owner that is not a superuser", { skip }, () => {
  test("M3 installs in its cutover, a visitor reads the page, and nobody unexpected may do anything", async () => {
    const server = await startPostgres();
    let session;
    try {
      const [platform, ...files] = [...M1_COMPLETE, ...M3_SQL];
      server.load(`${platform}
        create role migration_owner nologin nosuperuser createrole bypassrls;
        create role authenticator nologin noinherit;
        grant anon, authenticated, service_role to authenticator;
        grant create on database postgres to migration_owner;
        grant create, usage on schema public to migration_owner;
        grant usage on schema auth, storage, supabase_migrations to migration_owner;
        grant select on supabase_migrations.schema_migrations to migration_owner;
        grant select, references, trigger on auth.users to migration_owner;
        alter table storage.buckets owner to migration_owner;
        alter table storage.objects owner to migration_owner;
        alter default privileges for role migration_owner in schema public grant all on tables to anon, authenticated, service_role;
        alter default privileges for role migration_owner in schema public grant all on functions to anon, authenticated, service_role;`);
      for (const sql of files) server.load(`set local role migration_owner;\n${sql}`);
      session = server.connect();
      const db = publisher(actor(plain(session)));
      await db.call(publishCalls.switchTo(true));
      const { uid, slug } = await db.athleteWithDraft({ bio: "Hello" });
      await db.publishDraft(uid);
      assert.equal((await pageOf(db, slug)).profile.bio, "Hello");
      await db.checkOwnership("migration_owner");
      assert.deepEqual(await db.call("private.unexpected_writers() || private.unexpected_callers()"), []);
      await assert.rejects(pageOf(db, slug, "service_role"), { code: "42501" });
    } finally {
      await session?.close();
      server.stop();
    }
  });
});

describe("a visitor reads while the athlete publishes again", { skip }, () => {
  let server, athlete, visitor;
  const connect = () => { const session = server.connect(); return { ...publisher(actor(plain(session))), close: () => session.close() }; };
  before(async () => {
    server = await start();
    athlete = connect();
    visitor = connect();
    await athlete.call(publishCalls.switchTo(true));
  });
  after(async () => { await athlete?.close(); await visitor?.close(); server?.stop(); });

  /** Version n: its bio and its look both say which one it is. */
  const LOOKS = ["cinematic", "editorial", "highlight", "portrait", "prospect"];
  const version = (n) => ({ bio: `version ${n}`, design_settings: { ...DEFAULT_DESIGN, look: LOOKS[n % LOOKS.length] } });
  const isWhole = (page) => assert.equal(page.design.look, LOOKS[Number(page.profile.bio.split(" ")[1]) % LOOKS.length], JSON.stringify([page.version, page.profile.bio, page.design.look]));

  test("before the commit it is the old page, whole; after it, the new one, whole; and it never waits", async () => {
    const { uid, slug } = await athlete.athleteWithDraft(version(0));
    await athlete.publishDraft(uid);
    const old = await pageOf(visitor, slug);
    await athlete.save(uid, version(1));
    const record = await athlete.begin(uid);
    await athlete.upload(record);
    await athlete.run("begin");
    await athlete.commit(record, uid);
    assert.deepEqual(await pageOf(visitor, slug), old, "the publish is not committed yet");
    await athlete.run("commit");
    const now = await pageOf(visitor, slug);
    assert.deepEqual([now.profile.bio, now.design.look, now.version, now.profile.hero_photo_path], ["version 1", "editorial", record.publication_id, record.destination_path]);
    assert.notEqual(now.version, old.version);
  });

  test("two separate reads DO mix versions, and nothing in the 18 columns says so: why this is one answer", async () => {
    const { uid, slug } = await athlete.athleteWithDraft(version(0));
    await athlete.publishDraft(uid);
    const [profile] = await visitor.publicPage(slug);
    await athlete.save(uid, version(1));
    await athlete.publishDraft(uid);
    const { design } = await pageOf(visitor, slug); // what a separate design read would answer now
    assert.deepEqual([profile.bio, design.look], ["version 0", "editorial"], "version 0's words in version 1's look");
    assert.equal(Object.keys(profile).some((name) => /revision|version|published_at/.test(name)), false);
  });

  test("hundreds of reads during republishing and unpublishing: every answer is one whole version, or null", async () => {
    const { uid, slug } = await athlete.athleteWithDraft(version(0));
    await athlete.publishDraft(uid);
    let running = true;
    const seen = new Map();
    const reading = (async () => {
      for (let reads = 0; running || reads < 200; reads += 1) {
        const page = await pageOf(visitor, slug);
        if (page) isWhole(page);
        const key = page ? page.version : "null";
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
    })();
    try {
      for (let n = 1; n <= 15; n += 1) {
        await athlete.save(uid, version(n));
        await athlete.publishDraft(uid);
        if (n % 5 === 0) {
          await athlete.callAs(uid, "public.unpublish_own_profile()");
          await athlete.publishDraft(uid);
        }
      }
    } finally {
      running = false;
    }
    await reading;
    assert.ok(seen.size >= 5, `the reads overlapped many versions: ${JSON.stringify([...seen])}`);
  });
});
