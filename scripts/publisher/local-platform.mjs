/**
 * LOCAL ONLY. What a hosted project would have to be given before the publisher could run against it, in the form the local lab and the
 * tests need: the publisher's role, the published bucket and its policies. And the two databases that can stand behind the lab.
 *
 * NOTHING HERE IS DEPLOYABLE OR APPROVED. On a real project the role, its credential (gate H0-15), the bucket and the policies (H1) are the
 * founders' decision and a reviewed migration. This text shows how little the publisher needs, and lets its refusals be tested.
 */
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { M1_COMPLETE, M3_SQL } from "../m3-files.mjs";
import { startPostgres } from "../postgres-container.mjs";

export const PUBLISHER_ROLE = "athlesite_publisher";
export const PUBLISHED_BUCKET = "athlete-media-published";

/** Everything the publisher may run. */
export const PUBLISHER_FUNCTIONS = [
  "public.commit_publication(uuid,uuid)",
  "public.publication_status(uuid,uuid,integer,uuid,integer,text)",
  "public.publisher_access_problems()",
  "public.publisher_may_delete(text)",
  "public.publisher_may_insert(text)",
  "public.sweep_list(uuid)",
  "public.sweep_mark(uuid)",
  "public.sweep_owners(uuid,integer)",
  "public.sweep_report(uuid)",
];
const MAY = `execute on function ${PUBLISHER_FUNCTIONS.join(", ")}`;

/** The role has no password and cannot sign in: the Data API's own login becomes it, for a request that carries its key. */
const PUBLISHER_SQL = `
  create role ${PUBLISHER_ROLE} nologin noinherit;
  alter role ${PUBLISHER_ROLE} set statement_timeout = '10s';
  grant usage on schema public, storage to ${PUBLISHER_ROLE};

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('${PUBLISHED_BUCKET}', '${PUBLISHED_BUCKET}', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']);
  -- As in Supabase Storage: one object for each name.
  create unique index bucketid_objname on storage.objects (bucket_id, name);

  grant select, insert, delete on storage.objects to ${PUBLISHER_ROLE};
  create policy "Publisher stores the photo of an open attempt" on storage.objects for insert to ${PUBLISHER_ROLE}
  with check (bucket_id = '${PUBLISHED_BUCKET}' and (select public.publisher_may_insert(name)));
  create policy "Publisher sees a photo it may delete" on storage.objects for select to ${PUBLISHER_ROLE}
  using (bucket_id = '${PUBLISHED_BUCKET}' and (select public.publisher_may_delete(name)));
  create policy "Publisher deletes a photo nobody needs" on storage.objects for delete to ${PUBLISHER_ROLE}
  using (bucket_id = '${PUBLISHED_BUCKET}' and (select public.publisher_may_delete(name)));
`;

/** SQL that switches publishing. The audit of 04 refuses it while anybody may run the publisher's functions, because approving one is
 *  the founders' decision. So here, and only here, the grant steps aside for that moment. */
export const switchPublishing = (on) => `do $$ begin
  revoke ${MAY} from ${PUBLISHER_ROLE};
  perform private.set_publishing(${on === true});
  grant ${MAY} to ${PUBLISHER_ROLE};
end $$`;
/** The founders' setting for cleanup, TESTS ONLY: every value given here is made up. One time stands for all three kinds of photo;
 *  { replaced, unpublished, withdrawn } tells them apart. */
export const cleanupSetting = (enabled, keep = null, lateUploadBound = null) => {
  const interval = (v) => (v == null ? "null" : `interval '${v}'`);
  const { replaced, unpublished, withdrawn } = keep !== null && typeof keep === "object" ? keep : { replaced: keep, unpublished: keep, withdrawn: keep };
  return `do $$ begin perform private.set_media_cleanup(${enabled === true}, ${[replaced, unpublished, withdrawn, lateUploadBound].map(interval).join(", ")}); end $$`;
};

const FILES = [...M1_COMPLETE, ...M3_SQL];
const CLAIM = "select set_config('request.jwt.claim.sub', $1, true)";
const ROLES = new Set(["anon", "authenticated", PUBLISHER_ROLE]);
const roleOf = (role) => { if (!ROLES.has(role)) throw new Error("not a role of the Data API"); return role; };

/**
 * Both have the same shape:
 *   exec(sql), query(sql, parameters)   as the owner, who stands for the founder and for what Storage does itself
 *   as({ role, uid }, work)             one request of the Data API: work(query) in one transaction as that role
 */

/** PostgreSQL 17 compiled to WebAssembly, inside this process. One connection, so requests wait for each other. */
export async function openPglite() {
  const db = new PGlite();
  for (const sql of FILES) await db.exec(sql);
  await db.exec(PUBLISHER_SQL);
  return {
    exec: (sql) => db.exec(sql),
    query: (sql, parameters) => db.query(sql, parameters),
    as: ({ role, uid = "" }, work) => db.transaction(async (tx) => {
      await tx.query(CLAIM, [uid]);
      await tx.exec(`set local role ${roleOf(role)}`);
      return work((sql, parameters) => tx.query(sql, parameters));
    }),
    close: () => db.close(),
  };
}

/**
 * A real, throwaway PostgreSQL 17 server with several connections (postgres-container.mjs). Requests come in through `authenticator`, a
 * login that has no right of its own and may only become one of the three roles, exactly as the hosted Data API does it.
 */
export async function openPostgres({ connections = 8 } = {}) {
  const server = await startPostgres();
  const all = new Set();
  try {
    for (const sql of FILES) server.load(sql);
    const password = randomBytes(24).toString("hex");
    server.load(`${PUBLISHER_SQL}
      create role authenticator login noinherit password '${password}';
      grant anon, authenticated, ${PUBLISHER_ROLE} to authenticator;`);
    const login = { user: "authenticator", password };
    const open = (as) => { const session = server.connect(undefined, as); all.add(session); return session; };
    const isRead = (sql) => /^\s*select\b/i.test(sql);
    const send = (session, sql, parameters) => (isRead(sql) ? session.query(sql, parameters) : session.run(sql, parameters));

    const owner = open();
    const free = Array.from({ length: connections }, () => open(login));
    const waiting = [];
    const take = () => (free.length > 0 ? Promise.resolve(free.pop()) : new Promise((resolve) => waiting.push(resolve)));
    const give = (session) => { const next = waiting.shift(); if (next) next(session); else free.push(session); };

    return {
      server,
      login,
      /** A connection of its own, as the owner or as a login. */
      connect: open,
      exec: (sql) => server.load(sql),
      query: (sql, parameters) => send(owner, sql, parameters),
      async as({ role, uid = "" }, work) {
        let session = await take();
        try {
          await session.run("begin");
          await session.query(CLAIM, [uid]);
          // The Data API applies the role's own settings, which SET ROLE does not.
          if (role === PUBLISHER_ROLE) await session.run("set local statement_timeout = '10s'");
          await session.run(`set local role ${roleOf(role)}`);
          const answer = await work((sql, parameters) => send(session, sql, parameters));
          await session.run("commit");
          return answer;
        } catch (error) {
          // A connection the server ended is replaced, like a pool does.
          await session.run("rollback").catch(() => { all.delete(session); session = open(login); });
          throw error;
        } finally {
          give(session);
        }
      },
      async close() {
        await Promise.all([...all].map((session) => session.close()));
        server.stop();
      },
    };
  } catch (error) {
    for (const session of all) await session.close().catch(() => undefined);
    server.stop();
    throw error;
  }
}
