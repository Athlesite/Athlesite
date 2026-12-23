/**
 * Behavior of db/m1/06_project_state.sql with one connection. Run by:
 *
 *  - m1-project-state-sql.test.mjs: PGlite, everywhere;
 *  - m1-project-state-postgres.test.mjs: a real PostgreSQL 17 server, which adds the races.
 *
 * That everything of 02 to 05 still behaves the same with 06 added is shown by the suites of 02
 * and 04, which run with it applied.
 */
import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, calls, closeRecordOnly, END_INSTALL, openRecordOnly } from "./m1-drafts-suite.mjs";
import { publishCalls, publisher } from "./m1-publishing-suite.mjs";
import { prerequisiteProblems, statementsOf } from "./check-migration-cutover.mjs";

export const stateCalls = {
  start: (label) => `private.start_cutover(${label === null ? "null" : `'${label}'`})`,
  require: (label) => `private.require_cutover('${label}')`,
  clear: (label) => `private.clear_cutover('${label}')`,
  open: (uid) => `private.open_account_deletion('${uid}')`,
};
export const refusal = (detail) => ({ code: "55000", detail });

/** What the row says, without the time: [state, label], or undefined when it is gone. */
export const stateOf = async (db) => {
  const [row] = await db.rows("select state, label, started_at is not null as timed from private.project_state");
  if (row) assert.equal(row.timed, row.state === "cutover");
  return row && [row.state, row.label];
};
/** Tests only; see closeRecordOnly. */
export const closeForTest = (db, uid) => db.run(closeRecordOnly(`owner_user_id = '${uid}'`));
export const closeAllForTest = (db) => db.run(closeRecordOnly("closed_at is null"));

/** `open` builds a database from every M1 file and does NOT end the first installation. */
export function projectStateSuite(open) {
  let db;
  let close;
  before(async () => {
    const session = await open();
    close = session.close;
    db = publisher(actor({ query: session.query, run: session.run }));
  });
  after(() => close?.());

  const start = (label) => db.call(stateCalls.start(label));
  const clear = (label) => db.call(stateCalls.clear(label));
  const openDeletion = (uid) => db.call(stateCalls.open(uid));
  const deletions = async (uid) =>
    (await db.rows("select closed_at is null as open from public.account_deletions where owner_user_id = $1", [uid]))[0]?.open;
  /** Refused with this reason, and the row is as it was. */
  async function refused(work, detail) {
    const was = await stateOf(db);
    await assert.rejects(work(), refusal(detail));
    assert.deepEqual(await stateOf(db), was);
  }
  /** Runs in a transaction that is undone, for what only an owner who skips the rules could do. */
  async function undone(work) {
    await db.run("begin");
    try {
      await work();
    } finally {
      await db.run("rollback");
    }
  }

  // First: the tests below need it to have ended.
  test("a new installation is a cutover: no deletion opens until a founder ends it by its name", async () => {
    assert.deepEqual(await stateOf(db), ["cutover", "m1-install"]);
    const { uid } = await db.user();
    await refused(() => openDeletion(uid), "project-state:cutover");
    await refused(() => start("m1b"), "project-state:cutover");
    await refused(() => clear("m1b"), "project-state:label");
    await db.run(END_INSTALL);
    assert.deepEqual(await stateOf(db), ["normal", null]);
    assert.equal((await openDeletion(uid)).deletion, "opened");
    await closeForTest(db, uid);
  });

  describe("after the installation", () => {
    // Each test starts in the normal state with no deletion open.
    beforeEach(async () => {
      await closeAllForTest(db);
      const [state, label] = await stateOf(db);
      if (state === "cutover") await clear(label);
    });

    test("a cutover starts, is checked, and ends, only under its own name", async () => {
      const started = await start("m1b");
      assert.deepEqual([started.state, started.label], ["cutover", "m1b"]);
      assert.ok(started.started_at);
      await db.call(stateCalls.require("m1b"));
      await refused(() => start("m1b"), "project-state:cutover");
      await refused(() => start("m3"), "project-state:cutover");
      for (const wrong of ["m3", "M1B", "", "m1b "]) {
        await refused(() => clear(wrong), "project-state:label");
        await refused(() => db.call(stateCalls.require(wrong)), "project-state:label");
      }
      await refused(() => db.call("private.clear_cutover(null)"), "project-state:label");
      await refused(() => db.call("private.require_cutover(null)"), "project-state:label");
      assert.deepEqual(await clear("m1b"), { state: "normal", label: null, started_at: null });
      await refused(() => clear("m1b"), "project-state:normal");
      await refused(() => db.call(stateCalls.require("m1b")), "project-state:normal");
    });

    test("a cutover needs a plain name", async () => {
      await assert.rejects(start(null), { code: "22004" });
      for (const bad of ["", "M1B", "m 1", "-m1", "a", "a".repeat(64), "m1\n"]) {
        await assert.rejects(start(bad), { code: "23514" }, JSON.stringify(bad));
      }
      assert.deepEqual(await stateOf(db), ["normal", null]);
    });

    test("during a cutover nothing opens a deletion, whichever way it is tried", async () => {
      const [never, closed] = [await db.athlete(), await db.athlete()];
      await openDeletion(closed.uid);
      await closeForTest(db, closed.uid);
      await start("m1b");
      const gone = randomUUID();
      for (const work of [
        () => openDeletion(never.uid),
        () => openDeletion(closed.uid),
        () => db.call(`private.settle_deletion_address('${gone}', 'gone@example.com')`),
        // Also by someone who claims to be one of the functions.
        () => db.run(openRecordOnly(never.uid)),
        () => db.run(openRecordOnly(closed.uid)),
      ]) {
        await refused(work, "project-state:cutover");
      }
      assert.deepEqual([await deletions(never.uid), await deletions(closed.uid), await deletions(gone)], [undefined, false, undefined]);
      assert.equal(await db.call(`private.owner_eligible('${never.uid}')`), true, "and nothing was taken from the athlete");
    });

    test("an open deletion stops a cutover, also when its account is gone, until it is closed", async () => {
      const { uid } = await db.athlete();
      await openDeletion(uid);
      await refused(() => start("m1b"), "deletion:open");
      await db.run(`delete from auth.users where id = '${uid}'`);
      await refused(() => start("m1b"), "deletion:open");
      assert.equal((await openDeletion(uid)).deletion, "already_open");
      await closeForTest(db, uid);
      assert.equal((await start("m1b")).state, "cutover");
    });

    test("one open deletion among closed ones is enough", async () => {
      const people = [await db.user(), await db.user(), await db.user()];
      for (const { uid } of people) await openDeletion(uid);
      for (const { uid } of [people[0], people[2]]) await closeForTest(db, uid);
      await refused(() => start("m1b"), "deletion:open");
    });

    test("the row cannot be written around the functions", async () => {
      const table = "private.project_state";
      const attempts = [
        `update ${table} set state = 'cutover', label = 'm1b', started_at = now()`,
        `update ${table} set state = 'normal', label = null, started_at = null`,
        `update ${table} set id = id`,
        `delete from ${table}`,
        `truncate ${table}`,
        `insert into ${table} (state) values ('normal')`,
      ];
      for (const sql of attempts) await refused(() => db.run(sql), "project-state:protected");
      await assert.rejects(db.run(`insert into ${table} (id, state, label, started_at) values (false, 'cutover', 'x1', now())`), { code: "23514" });
      await assert.rejects(db.run(`insert into ${table} (state, label, started_at) values ('cutover', 'x1', now())`), { code: "23505" });
      await start("m1b");
      for (const sql of [...attempts, `update ${table} set label = 'm3'`]) await refused(() => db.run(sql), "project-state:protected");
    });

    test("not even someone who sets the marker can enter a cutover while a deletion is open", async () => {
      const { uid } = await db.user();
      await openDeletion(uid);
      await undone(async () => {
        await db.run("set local athlesite.project_state = 'change'");
        await assert.rejects(
          db.run("update private.project_state set state = 'cutover', label = 'm1b', started_at = now()"), refusal("deletion:open")
        );
      });
    });

    test("the marker does not outlive the call that set it", async () => {
      await undone(async () => {
        await start("m1b");
        await assert.rejects(
          db.run("update private.project_state set state = 'normal', label = null, started_at = null"), refusal("project-state:protected")
        );
      });
    });

    test("the record of an open deletion cannot be removed, moved or hidden", async () => {
      const { uid } = await db.user();
      await openDeletion(uid);
      const where = `where owner_user_id = '${uid}'`;
      for (const sql of [
        `delete from public.account_deletions ${where}`,
        `update public.account_deletions set owner_user_id = '${randomUUID()}' ${where}`,
        "truncate public.account_deletions",
      ]) {
        await assert.rejects(db.run(sql), refusal("deletion:open"), sql);
      }
      assert.equal(await deletions(uid), true);
      await closeForTest(db, uid);
      await db.run(`delete from public.account_deletions ${where}`);
    });

    // Founder review of PR #54, finding 2. Nothing can yet prove that a deletion is complete, so
    // nothing may say so. Before, the first of these went through, and a cutover then started.
    test("no write closes a deletion, and no cutover starts after the attempt", async () => {
      const NOT_COMPLETE = "deletion:not-complete";
      const [present, gone, never] = [await db.athlete(), await db.athlete(), await db.user()];
      for (const { uid } of [present, gone]) await openDeletion(uid);
      await db.run(`delete from auth.users where id = '${gone.uid}'`);
      assert.equal(await db.call(`exists (select 1 from auth.users where id = '${present.uid}')`), true);
      const table = "public.account_deletions";
      const attempts = [
        ...[present, gone].flatMap(({ uid }) => [
          `update ${table} set closed_at = clock_timestamp() where owner_user_id = '${uid}'`,
          `update ${table} set closed_at = '-infinity', address_settled_at = now() where owner_user_id = '${uid}'`,
          `insert into ${table} (owner_user_id) values ('${uid}') on conflict (owner_user_id) do update set closed_at = now()`,
        ]),
        `update ${table} set closed_at = now()`,
        `insert into ${table} (owner_user_id, closed_at) values ('${never.uid}', now())`,
        `insert into ${table} (owner_user_id, closed_at) values ('${randomUUID()}', now())`,
        `merge into ${table} d using (select 1) s on d.owner_user_id = '${gone.uid}' when matched then update set closed_at = now()`,
      ];
      // Nor for someone who claims to be one of the functions, or skips ordinary triggers.
      for (const claim of [
        "", "set local athlesite.account_deletion = 'change'", "set local athlesite.project_state = 'change'",
        "set local session_replication_role = 'replica'",
      ]) {
        for (const sql of attempts) {
          await undone(async () => {
            if (claim) await db.run(claim);
            // An upsert is an insert first, which only the functions of 05 may do.
            const detail = sql.includes("on conflict") && !claim.includes("account_deletion") ? "deletion:protected" : NOT_COMPLETE;
            await assert.rejects(db.run(sql), refusal(detail), `${claim}: ${sql}`);
          });
        }
      }
      await assert.rejects(db.run(attempts[0]), refusal(NOT_COMPLETE));
      await refused(() => start("m1b"), "deletion:open");
      assert.deepEqual([await deletions(present.uid), await deletions(gone.uid), await deletions(never.uid)], [true, true, undefined]);
    });

    // INV-004 again. The wait for late uploads is counted from opened_at.
    test("nobody can say that a deletion was opened at another time", async () => {
      const [one, never] = [await db.user(), await db.user()];
      await openDeletion(one.uid);
      const openedAt = async (uid) => (await db.rows("select opened_at::text as at from public.account_deletions where owner_user_id = $1", [uid]))[0]?.at;
      const was = await openedAt(one.uid);
      const table = "public.account_deletions";
      for (const claim of ["", "set local athlesite.account_deletion = 'change'", "set local session_replication_role = 'replica'"]) {
        for (const sql of [
          `update ${table} set opened_at = '2000-01-01' where owner_user_id = '${one.uid}'`,
          `update ${table} set opened_at = '-infinity'`,
          `update ${table} set opened_at = opened_at + interval '1 day' where owner_user_id = '${one.uid}'`,
          `update ${table} set opened_at = now(), address_settled_at = now() where owner_user_id = '${one.uid}'`,
        ]) {
          await undone(async () => {
            if (claim) await db.run(claim);
            await assert.rejects(db.run(sql), refusal("deletion:protected"), `${claim}: ${sql}`);
          });
        }
      }
      // One opened as the functions do it starts now, whatever time it brings along.
      await undone(async () => {
        await db.run("set local athlesite.account_deletion = 'change'");
        await db.run(`insert into ${table} (owner_user_id, opened_at) values ('${never.uid}', '2000-01-01')`);
        assert.equal(await db.call(`(select opened_at > now() - interval '1 minute' from ${table} where owner_user_id = '${never.uid}')`), true);
      });
      assert.equal((await openDeletion(one.uid)).deletion, "already_open");
      assert.equal(await openedAt(one.uid), was, "running it again does not start the wait again");
      // Closed and opened again, the wait does start again.
      await db.run(closeRecordOnly(`owner_user_id = '${one.uid}'`, "opened_at = '2000-01-01', closed_at = now()"));
      await assert.rejects(db.run(`update ${table} set opened_at = '1999-01-01' where owner_user_id = '${one.uid}'`), refusal("deletion:protected"));
      assert.equal((await openDeletion(one.uid)).deletion, "opened");
      assert.equal(await db.call(`(select opened_at > now() - interval '1 minute' from ${table} where owner_user_id = '${one.uid}')`), true);
    });

    // INV-005 again. An invitation that an account has claimed, while that account is being deleted.
    test("replica mode moves, revives or invents no claimed invitation", async () => {
      const [gone, other] = [await db.athlete(), await db.user()];
      await openDeletion(gone.uid);
      const invite = async () => (await db.rows("select owner_user_id, revoked_at is not null as revoked from public.pilot_invites where email = $1", [gone.email]))[0];
      assert.deepEqual(await invite(), { owner_user_id: gone.uid, revoked: true });
      const at = `where email = '${gone.email}'`;
      const attempts = [
        `update public.pilot_invites set owner_user_id = '${other.uid}', revoked_at = null ${at}`,
        `update public.pilot_invites set owner_user_id = '${other.uid}' ${at}`,
        `update public.pilot_invites set owner_user_id = null ${at}`,
        `update public.pilot_invites set revoked_at = null ${at}`,
        `update public.pilot_invites set email = 'else-${gone.email}' ${at}`,
        `delete from public.pilot_invites ${at}`,
        `insert into public.pilot_invites (email, owner_user_id) values ('new-${gone.email}', '${other.uid}')`,
      ];
      for (const mode of ["origin", "replica"]) {
        // Also with the two words the functions of 02 say.
        for (const word of ["", "claim", "revoke"]) {
          for (const sql of attempts) {
            await undone(async () => {
              await db.run(`set local session_replication_role = '${mode}'`);
              await db.run(`set local athlesite.invite_change = '${word}'`);
              await assert.rejects(db.run(sql), { code: "42501" }, `${mode} ${word}: ${sql}`);
            });
          }
        }
      }
      assert.deepEqual(await invite(), { owner_user_id: gone.uid, revoked: true });
      assert.equal(await db.call(`private.owner_eligible('${other.uid}')`), false);
      assert.equal(await db.call("(select tgenabled::text from pg_trigger where tgname = 'guard_pilot_invite')"), "A");
    });

    // INV-005, once more. TRUNCATE runs no row trigger. The deletion below shut out only the new address;
    // the claimed invitation is all that remembers the old one, and an older copy of it is unclaimed.
    test("the invitations cannot be emptied, so an older copy cannot let a deleted address back in", async () => {
      const gone = await db.athlete();
      await db.run(`update auth.users set email = 'moved-${gone.email}' where id = '${gone.uid}'`);
      await openDeletion(gone.uid);
      assert.deepEqual(await db.rows("select email from private.deletion_addresses where owner_user_id = $1", [gone.uid]), [{ email: `moved-${gone.email}` }]);
      const everything = () => db.rows("select * from public.pilot_invites order by email");
      const before = await everything();
      await db.run("create table public.refers_to_invites (email text references public.pilot_invites)");
      for (const mode of ["origin", "replica"]) {
        for (const word of ["", "claim", "revoke"]) {
          for (const sql of ["truncate public.pilot_invites cascade", "truncate public.refers_to_invites, public.pilot_invites"]) {
            await undone(async () => {
              await db.run(`set local session_replication_role = '${mode}'`);
              await db.run(`set local athlesite.invite_change = '${word}'`);
              await assert.rejects(db.run(sql), refusal("invitation:protected"), `${mode} ${word}: ${sql}`);
            });
          }
        }
      }
      await db.run("drop table public.refers_to_invites");
      assert.deepEqual(await everything(), before);
      // What the older copy would do: it changes nothing, and nobody gets in.
      await db.run(`insert into public.pilot_invites (email) values ('${gone.email}') on conflict do nothing`);
      await assert.rejects(db.run(`insert into public.pilot_invites (email) values ('${gone.email}')`), { code: "23505" });
      const next = await db.user(gone.email);
      assert.equal(await db.callAs(next.uid, calls.attest()), "refused");
      assert.equal(await db.call(`private.owner_eligible('${next.uid}')`), false);
      // Taking back one that nobody claimed is still a founder's to do.
      await db.invite("typo@example.com");
      await db.run("delete from public.pilot_invites where email = 'typo@example.com'");
    });

    // Only this suite's helper leaves a closed record. Its time is still nobody's to change.
    test("the time a deletion was closed cannot be changed either", async () => {
      const { uid } = await db.user();
      await openDeletion(uid);
      await closeForTest(db, uid);
      const at = `update public.account_deletions set closed_at = closed_at - interval '1 day' where owner_user_id = '${uid}'`;
      await assert.rejects(db.run(at), refusal("deletion:not-complete"));
      assert.deepEqual(await db.call("private.guards_off()"), [], "the helper put the guard back");
    });

    // INV-004.
    test("a record written by hand is refused, in either state: it would end no invitation", async () => {
      const [never, closed] = [await db.user(), await db.user()];
      await openDeletion(closed.uid);
      await closeForTest(db, closed.uid);
      await db.invite(never.email);
      const open = `insert into public.account_deletions (owner_user_id) values`;
      for (const state of ["normal", "cutover"]) {
        if (state === "cutover") await start("m1b");
        for (const sql of [
          `${open} ('${never.uid}')`,
          `${open} ('${closed.uid}') on conflict (owner_user_id) do update set closed_at = null`,
          `update public.account_deletions set closed_at = null where owner_user_id = '${closed.uid}'`,
          `update public.account_deletions set address_settled_at = now() where owner_user_id = '${closed.uid}'`,
          `insert into public.account_deletions (owner_user_id, address_settled_at) values ('${never.uid}', now())`,
        ]) {
          await refused(() => db.run(sql), "deletion:protected");
        }
      }
      assert.deepEqual([await deletions(never.uid), await deletions(closed.uid)], [undefined, false]);
      // The marker that lets the functions do it does not outlive them.
      await clear("m1b");
      await undone(async () => {
        await openDeletion(closed.uid);
        await assert.rejects(db.run(`${open} ('${never.uid}')`), refusal("deletion:protected"));
      });
      await undone(async () => {
        // The one way through that records no address, and so never says it a second time.
        await db.run(`update auth.users set email_confirmed_at = null where id = '${closed.uid}'`);
        assert.equal((await openDeletion(closed.uid)).unclaimed_invitation, "address_unknown");
        await assert.rejects(db.run(`${open} ('${never.uid}')`), refusal("deletion:protected"));
      });
      await undone(async () => {
        await db.call(`private.settle_deletion_address('${randomUUID()}', 'gone-${never.email}')`);
        await assert.rejects(db.run(`${open} ('${never.uid}')`), refusal("deletion:protected"));
      });
    });

    test("the addresses of an open deletion cannot be changed or removed", async () => {
      const { uid, email } = await db.user();
      await openDeletion(uid);
      const attempts = [
        `delete from private.deletion_addresses where owner_user_id = '${uid}'`,
        `update private.deletion_addresses set email = 'other-${email}' where owner_user_id = '${uid}'`,
        "truncate private.deletion_addresses",
      ];
      for (const mode of ["origin", "replica"]) {
        for (const sql of attempts) {
          await undone(async () => {
            await db.run(`set local session_replication_role = '${mode}'`);
            await assert.rejects(db.run(sql), refusal("deletion:open"), `${mode}: ${sql}`);
          });
        }
      }
      await closeForTest(db, uid);
      await db.run(attempts[0]);
    });

    // STATE-001. In a transaction that is undone, so that the guard is back afterwards.
    test("a guard that is switched off or gone does not let a cutover start, or go on", async () => {
      const { uid } = await db.user();
      await openDeletion(uid);
      // The question inside the function, by itself: nothing else is left to refuse.
      await undone(async () => {
        await db.run("alter table private.project_state disable trigger guard_project_state");
        await db.run("create or replace function private.guards_off() returns text[] language sql as $$ select '{}'::text[] $$");
        await assert.rejects(start("m1b"), refusal("deletion:open"));
      });
      await closeForTest(db, uid);
      const guards = await db.rows(`select t.tgrelid::regclass::text as on_table, t.tgname::text as name, t.tgenabled::text as enabled from pg_trigger t
        where not t.tgisinternal and t.tgname ~ '^(guard_|shut_out_)' order by 1, 2`);
      assert.equal(guards.length, 14);
      assert.deepEqual(await db.call("private.guards_off()"), []);
      for (const { on_table, name, enabled } of guards) {
        const relation = on_table.includes(".") ? on_table : `public.${on_table}`;
        for (const how of [`alter table ${relation} disable trigger ${name}`, `drop trigger ${name} on ${relation}`,
          `alter table ${relation} enable replica trigger ${name}`, ...(enabled === "A" ? [`alter table ${relation} enable trigger ${name}`] : [])]) {
          await undone(async () => {
            await db.run(how);
            await assert.rejects(start("m1b"), refusal(`guards-off:${relation}.${name}`), how);
          });
        }
      }
      await start("m1b");
      for (const work of [() => db.call(stateCalls.require("m1b")), () => clear("m1b")]) {
        await undone(async () => {
          await db.run("alter table auth.users disable trigger shut_out_new_address");
          await assert.rejects(work(), refusal("guards-off:auth.users.shut_out_new_address"));
        });
      }
    });

    // STATE-002. With the trigger off, the functions still ask for themselves, and there is no other
    // function that opens one.
    test("the functions that open a deletion ask the row themselves, before anything else", async () => {
      const { uid } = await db.user();
      await start("m1b");
      const writers = await db.rows(`select p.oid::regprocedure::text as name from pg_proc p
        where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and p.prosrc ~ 'insert into public\.account_deletions' order by 1`);
      assert.deepEqual(writers.map(({ name }) => name), ["private.open_account_deletion(uuid)", "private.settle_deletion_address(uuid,text)"]);
      for (const call of [stateCalls.open(uid), `private.settle_deletion_address('${randomUUID()}', 'gone@example.com')`]) {
        await undone(async () => {
          await db.run("alter table public.account_deletions disable trigger guard_account_deletion");
          await assert.rejects(db.call(call), refusal("project-state:cutover"));
        });
      }
    });

    /**
     * INV-005. What replica mode really does here. The guards on our own tables still refuse. The two
     * on auth.users do not run, so an address can be missed, which nothing in the database can see
     * once that account is gone. This records the limit; the founders' repair is in db/m1/README.md.
     */
    test("replica mode: our own guards hold, the ones on auth.users do not, and running the deletion again repairs it", async () => {
      const replica = async (sql) => {
        await db.run("set session_replication_role = 'replica'");
        try {
          await db.run(sql);
        } finally {
          await db.run("reset session_replication_role");
        }
      };
      const usable = async (email) => (await db.rows("select revoked_at is null as usable from public.pilot_invites where email = $1", [email]))[0].usable;
      const { uid, email } = await db.user();
      await openDeletion(uid);
      for (const sql of [`update public.pilot_invites set revoked_at = null where email = '${email}'`, `delete from public.pilot_invites where email = '${email}'`]) {
        await assert.rejects(replica(sql), refusal("deletion:open"));
      }
      const next = `next-${email}`;
      await db.invite(next);
      await replica(`update auth.users set email = '${next}' where id = '${uid}'`);
      assert.equal(await usable(next), true, "the limit: nothing ended it");
      // For as long as the account is there, nobody else gets in with it.
      const other = await db.user(next);
      await assert.rejects(db.callAs(other.uid, calls.attest()), refusal("deletion:open"));
      assert.equal((await openDeletion(uid)).unclaimed_invitation, "revoked");
      assert.equal(await db.callAs(other.uid, calls.attest()), "refused");
    });

    test("the rules also hold where ordinary triggers are skipped", async () => {
      const { uid } = await db.user();
      await start("m1b");
      await undone(async () => {
        await db.run("set local session_replication_role = 'replica'");
        await assert.rejects(db.run(openRecordOnly(uid)), refusal("project-state:cutover"));
      });
      await undone(async () => {
        await db.run("set local session_replication_role = 'replica'");
        await assert.rejects(db.run("delete from private.project_state"), refusal("project-state:protected"));
      });
      const { rows } = { rows: await db.rows("select tgname::text as name, tgenabled::text as enabled from pg_trigger where tgname like 'guard_project_state%' or tgname like 'guard_account_deletion%' order by 1") };
      assert.deepEqual(rows.map((row) => row.enabled), ["A", "A", "A", "A"]);
    });

    // Only an owner who switches the trigger off can bring these about.
    test("a missing row, or a state nobody knows, refuses everything", async () => {
      const { uid } = await db.user();
      const everything = [
        () => openDeletion(uid), () => start("m1b"), () => clear("m1b"), () => db.call(stateCalls.require("m1b")),
        () => db.run(openRecordOnly(uid)),
      ];
      for (const damage of [
        "delete from private.project_state",
        "alter table private.project_state drop constraint project_state_state_check, drop constraint project_state_check; update private.project_state set state = 'odd'",
        "alter table private.project_state drop constraint project_state_check, alter column state drop not null; update private.project_state set state = null",
      ]) {
        for (const work of everything) {
          await undone(async () => {
            await db.run("alter table private.project_state disable trigger all");
            await db.run(damage);
            await db.run("alter table private.project_state enable always trigger guard_project_state");
            await assert.rejects(work(), refusal("project-state:missing"), damage);
          });
        }
      }
      // Put back by hand, it is a cutover, never normal.
      await undone(async () => {
        await db.run("alter table private.project_state disable trigger all");
        await db.run("delete from private.project_state");
        await db.run("alter table private.project_state enable always trigger guard_project_state");
        await db.run("savepoint empty");
        await assert.rejects(db.run("insert into private.project_state (state) values ('normal')"), refusal("project-state:protected"));
        await db.run("rollback to savepoint empty");
        await db.run("insert into private.project_state (state, label, started_at) values ('cutover', 'restored', now())");
        assert.deepEqual(await stateOf(db), ["cutover", "restored"]);
      });
    });

    test("a migration that fails leaves the cutover, and one whose check fails changes nothing", async () => {
      await start("m1b");
      await db.run("begin");
      await db.call(stateCalls.require("m1b"));
      await db.run("create table public.half_done (id int)");
      await assert.rejects(db.run("select 1 / 0"), { code: "22012" });
      await db.run("rollback");
      assert.deepEqual(await stateOf(db), ["cutover", "m1b"]);
      await refused(() => openDeletion(randomUUID()), "project-state:cutover");
      // Ending it in a transaction that fails does not end it.
      await undone(async () => {
        await clear("m1b");
      });
      assert.deepEqual(await stateOf(db), ["cutover", "m1b"]);
    });

    // MIG-001. The form that check-migration-cutover.mjs accepts, sent statement by statement and
    // never stopping at an error, as the most careless tool would.
    test("a migration in the accepted form applies only during its own cutover", async () => {
      const file = "-- M1b\nbegin;\nselect private.require_cutover('m1b');\ncreate table public.from_m1b (id int);\ncommit;\n";
      assert.deepEqual(prerequisiteProblems(file), []);
      const exists = () => db.call("(to_regclass('public.from_m1b') is not null)");
      const applied = async () => {
        const errors = [];
        for (const statement of statementsOf(file)) await db.run(statement).catch((error) => errors.push(error));
        return errors;
      };
      const refusedFile = async (detail) => {
        const [error] = await applied();
        assert.deepEqual({ code: error?.code, detail: error?.detail }, refusal(detail));
        assert.equal(await exists(), false);
      };
      await refusedFile("project-state:normal");
      await start("other");
      await refusedFile("project-state:label");
      await clear("other");
      await start("m1b");
      assert.deepEqual(await applied(), []);
      assert.equal(await exists(), true);
      assert.deepEqual(await stateOf(db), ["cutover", "m1b"]);
      await db.run("drop table public.from_m1b");
    });

    test("a later migration refuses an open deletion that someone let in", async () => {
      const { uid } = await db.user();
      await start("m1b");
      await undone(async () => {
        await db.run("alter table public.account_deletions disable trigger guard_account_deletion");
        await db.run(`insert into public.account_deletions (owner_user_id) values ('${uid}')`);
        await assert.rejects(db.call(stateCalls.require("m1b")), refusal("deletion:open"));
      });
      await undone(async () => {
        await db.run("alter table public.account_deletions disable trigger all");
        await db.run(`insert into public.account_deletions (owner_user_id) values ('${uid}')`);
        await assert.rejects(clear("m1b"), refusal("deletion:open"));
      });
    });

    test("any other isolation level is refused", async () => {
      const { uid } = await db.user();
      for (const level of ["repeatable read", "serializable"]) {
        for (const work of [() => start("m1b"), () => openDeletion(uid), () => clear("m1b"), () => db.call(stateCalls.require("m1b")),
          () => db.run(openRecordOnly(uid))]) {
          await db.run(`begin isolation level ${level}`);
          await assert.rejects(work(), { code: "25000" });
          await db.run("rollback");
        }
      }
    });

    test("athletes work as before during a cutover, and can always take their page down", async () => {
      const who = await db.athleteWithDraft({ bio: "before" });
      await db.call(publishCalls.switchTo(true));
      await db.publishDraft(who.uid);
      await start("m1b");
      assert.equal(await db.callAs(who.uid, calls.unpublish()), true);
      assert.deepEqual(await db.publicPage(who.slug), []);
      await db.save(who.uid, { bio: "during" });
      await db.publishDraft(who.uid);
      assert.equal((await db.publicPage(who.slug))[0].bio, "during");
      assert.equal(await db.callAs(who.uid, "public.own_deletion_is_open()"), false);
      await db.call(publishCalls.switchTo(false));
      assert.equal(await db.callAs(who.uid, calls.unpublish()), true, "also with publishing off");
      assert.deepEqual(await db.publicPage(who.slug), []);
    });

    // Asked of PostgreSQL for every role there is, not read from the grants.
    test("no role but the owner can read or change the row, or call any of it", async () => {
      const held = await db.rows(`
        select r.rolname::text as role, p from pg_roles r
        cross join unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) as p
        where not r.rolsuper and r.oid <> (select relowner from pg_class where oid = 'private.project_state'::regclass)
          and r.rolname not like 'pg\\_%' and has_table_privilege(r.oid, 'private.project_state', p)
        union all
        select r.rolname::text, p.oid::regprocedure::text from pg_roles r cross join pg_proc p
        where not r.rolsuper and r.oid <> p.proowner and p.pronamespace = 'private'::regnamespace
          and has_function_privilege(r.oid, p.oid, 'execute')`);
      assert.deepEqual(held, []);
      const { uid } = await db.athlete();
      const closed = await db.user();
      await openDeletion(closed.uid);
      await closeForTest(db, closed.uid);
      await start("m1b");
      for (const role of ["anon", "authenticated", "service_role"]) {
        for (const sql of [
          `select ${stateCalls.clear("m1b")}`, `select ${stateCalls.start("m3")}`, `select ${stateCalls.require("m1b")}`,
          "select * from private.project_state", "update private.project_state set state = 'normal', label = null, started_at = null",
          "delete from private.project_state", `insert into public.account_deletions (owner_user_id) values ('${uid}')`,
          `update public.account_deletions set closed_at = null where owner_user_id = '${closed.uid}'`, openRecordOnly(uid),
          "update public.account_deletions set closed_at = now()",
          `select ${stateCalls.open(uid)}`, `select private.settle_deletion_address('${uid}', 'x@example.com')`,
          "delete from private.deletion_addresses",
        ]) {
          await assert.rejects(db.as({ role, uid }, () => db.run(sql)), { code: "42501" }, `${role}: ${sql}`);
        }
      }
      assert.deepEqual(await stateOf(db), ["cutover", "m1b"]);
    });

    test("a grant on the row, or on its functions, stops publishing being switched on", async () => {
      for (const [grant, undo, detail] of [
        ["grant update on private.project_state to service_role", "revoke update on private.project_state from service_role", "service_role:UPDATE:private.project_state"],
        ["grant execute on function private.clear_cutover(text) to authenticated", "revoke execute on function private.clear_cutover(text) from authenticated", "authenticated:EXECUTE:private.clear_cutover(text)"],
      ]) {
        await db.run(grant);
        await assert.rejects(db.call(publishCalls.switchTo(true)), refusal(detail));
        await db.run(undo);
      }
    });
  });
}
