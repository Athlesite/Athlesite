/**
 * Tests the H0/H1 runner against a local stand-in. No network beyond this machine, no
 * secret, no hosted project. A green run here says the runner works and notices broken
 * permissions. It says nothing about Supabase.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configProblems, databaseOptions, environmentProblems, loadConfig, TEMPLATE, untestedKinds,
} from "./config.mjs";
import { startFakeSupabase } from "./fake-supabase.mjs";
import { checkRotation, cleanUp, runGates, runSafely, stop, switchOffAfterInterrupt } from "./gates.mjs";
import { createClient, fileNotFound, keyRefused, readAnswer, readDataAnswer, REQUESTS, sha256, signatureV4 } from "./requests.mjs";
import { loadSql, progressFile, publish } from "./run.mjs";
import { mintToken, newSigningKey } from "./tokens.mjs";

const KEY = newSigningKey();
const sql = loadSql();

async function withProject({ imageResizing = true, faults = {}, change = {} }, work) {
  const project = await startFakeSupabase({ signingKey: KEY, imageResizing, faults });
  const config = {
    baseUrl: project.baseUrl, projectRef: "a".repeat(20), region: "us-east-1",
    publishableKey: "sb_publishable_test", legacyAnonKey: change.legacyAnonKey ?? "sb_publishable_test",
    imageResizing: change.imageResizing ?? imageResizing, signingKey: KEY, signingKeyId: KEY.kid,
  };
  const context = {
    config, db: project.db, client: createClient(config, { timeout: 2_000 }),
    sql: { ...sql, ...change.sql }, stopWithin: 300, pollEvery: 50,
    saveMark: (mark) => {
      context.mark = mark;
    },
  };
  try {
    return await work(context, project);
  } finally {
    await project.close();
  }
}
const run = (options) => withProject(options, runGates);
const failures = (result) =>
  result.rows.filter((r) => r.result === "fail").map((r) => `${r.gate}-${r.number}`);

/**
 * Watches a connection. Every query must come inside a read-only transaction, which the
 * database enforces, and nothing else may be executed at all.
 */
function watch(db) {
  const broken = [];
  let reading = false;
  return {
    broken,
    db: {
      query: (text, parameters) => {
        if (!reading) broken.push(text);
        return db.query(text, parameters);
      },
      exec: (text) => {
        if (text === "begin transaction read only") reading = true;
        else if (text === "rollback") reading = false;
        else broken.push(text);
        return db.exec(text);
      },
    },
  };
}

describe("a correct project", () => {
  test("H1 passes, H0 is conditional, and the later commands work", async () => {
    await withProject({}, async (context, project) => {
      const result = await runGates(context);
      assert.deepEqual(result.rows.filter((r) => r.result !== "pass"), []);
      assert.deepEqual([result.H1, result.H0, result.publisherOff], ["PASS", "CONDITIONAL", true]);
      assert.equal(result.rows.length, 5 + 10 + 13);
      assert.equal(result.stillToDo.length, 2);

      // The report must be safe to show.
      assert.doesNotMatch(
        JSON.stringify(result), /eyJ|token=|127\.0\.0\.1|sb_publishable|[0-9a-f]{8}-[0-9a-f]{4}-/
      );

      const [{ on }] = await context.db.query("select pg_has_role('authenticator', 'h0_publisher', 'SET') as on");
      assert.equal(on, false);
      assert.deepEqual(await stop(context), { publisherOff: true });

      assert.equal((await checkRotation(context))["H0-14"], "fail", "the old key still works");
      const { db } = context;
      const photo = "bucket_id = 'h1-control' and name = 'c/a.png'";
      await db.exec(`update storage.objects set name = 'c/hidden.png' where ${photo}`);
      await assert.rejects(checkRotation(context), /run the gates first/);
      await db.exec("update storage.objects set name = 'c/a.png' where name = 'c/hidden.png'");
      project.revokeKey();
      assert.equal((await checkRotation(context))["H0-14"], "pass");
      await assert.rejects(cleanUp(context), /delete the project instead/);
    });
    await withProject({}, async (context) => {
      await runGates(context);
      assert.deepEqual(await cleanUp({ ...context, sql: { ...sql, cleanup: "select 1" } }), { clean: false });
      assert.deepEqual(await cleanUp(context), { clean: true });
      assert.equal((await runGates(context)).H1, "PASS", "a cleaned project can be used again");
    });
  });

  test("cleanup also removes what the first version of the setup made", async () => {
    await withProject({}, async (context) => {
      await runGates(context);
      await context.db.exec(`
        drop policy "h1 anyone signs a published photo by name" on storage.objects;
        create policy "h1 anyone reads a published photo by name"
        on storage.objects for select to anon, authenticated
        using (
          bucket_id = 'h1-published'
          and (storage.allow_any_operation(array['object.get_authenticated', 'object.sign']))
          and h0h1.is_published(name)
        );
        delete from storage.buckets where id = 'h1-empty';`);
      assert.deepEqual(await cleanUp(context), { clean: true });
      assert.equal((await runGates(context)).H1, "PASS");
    });
  });

  test("what the project cannot answer is untested, and H1 is then only conditional", async () => {
    const result = await run({ imageResizing: false, change: { legacyAnonKey: "" }, faults: { graphqlOff: true } });
    assert.deepEqual(failures(result), []);
    assert.deepEqual([result.H1, result.H0], ["CONDITIONAL", "CONDITIONAL"]);
    assert.deepEqual(
      result.stillToDo.slice(2).map((text) => text.split(": ")[1]), ["transform", "publicTransform", "s3", "GraphQL"]
    );
    assert.equal((await run({ faults: { graphqlOff: true } })).H1, "PASS");
  });
});

describe("a project that is not the test project is never changed", () => {
  const theirs = `
    create schema supabase_migrations;
    create table supabase_migrations.schema_migrations (version text);
    create table public.athlete_profiles (id int);
    insert into auth.users values (gen_random_uuid());
    insert into storage.buckets (id, public) values ('athlete-media', false);`;

  test("no command writes, whatever mark it is given", async () => {
    await withProject({ faults: { before: theirs } }, async (context) => {
      const sent = [];
      const { client } = context;
      context.client = Object.fromEntries(
        Object.entries(client).map(([name, send]) => [name, (...args) => (sent.push(name), send(...args))])
      );
      const { db, broken } = watch(context.db);
      context.db = db;

      const result = await runGates(context);
      assert.deepEqual([result.H0, result.H1], ["FAIL", "FAIL"]);
      assert.deepEqual(failures(result), ["setup-1"]);
      assert.equal(context.mark, undefined, "the mark of an earlier run must be kept");
      assert.equal(result.publisherOff, null, "it did not look, and must not claim to know");
      assert.match(result.stillToDo[0], /run the stop command/);

      for (const mark of [undefined, "", "'; drop table x; --", "0".repeat(36)]) {
        for (const command of [stop, cleanUp, checkRotation]) {
          await assert.rejects(command({ ...context, mark }), /no run has been made|nothing was changed/);
        }
      }
      assert.deepEqual(broken, []);
      assert.deepEqual(sent, [], "nothing may be sent over HTTP either");
    });
  });

  test("each sign of real use is enough to refuse, even with the right mark", async () => {
    for (const sign of theirs.split(";").map((s) => s.trim()).filter((s) => /^(insert|create table public)/.test(s))) {
      await withProject({}, async (context) => {
        await runGates(context);
        await context.db.exec(sign);
        const { db, broken } = watch(context.db);
        for (const command of [cleanUp, checkRotation]) {
          await assert.rejects(command({ ...context, db }), /nothing was changed/, sign);
        }
        assert.deepEqual(broken, []);
        // The mark alone proves the project, and switching off must not be blocked.
        assert.deepEqual(await stop(context), { publisherOff: true });
        await assert.rejects(context.db.exec(sql.cleanup));
      });
    }
  });

  test("another test project is refused, because its mark differs", async () => {
    await withProject({}, async (context) => {
      await runGates(context);
      const mark = "00000000-0000-4000-8000-000000000000";
      await assert.rejects(cleanUp({ ...context, mark }), /nothing was changed/);
    });
  });

  test("the proof itself cannot write", async () => {
    await withProject({}, async (context) => {
      const result = await runGates({ ...context, sql: { ...sql, preflight: "create table public.oops (id int)" } });
      assert.match(result.rows[0].problems.join(), /25006/);
    });
  });
});

describe("a project with a mistake never passes", () => {
  const setup = (from, to) => {
    assert.equal(sql.setup.split(from).length, 2, from);
    return { sql: { setup: sql.setup.replace(from, () => to) } };
  };
  const after = (text) => ({ sql: { setup: sql.setup.replace(/commit;\s*$/, `${text}\ncommit;`) } });
  /** The public policy, with one more operation than signing. */
  const signing = (extra) =>
    setup("storage.allow_only_operation('object.sign')", `storage.allow_any_operation(array['object.sign', '${extra}'])`);
  const mayInsert = `where c.path = p_name and c.state = 'pending' and not c.published
      and c.owner_eligible and c.expires_at > clock_timestamp()
  )`;

  // Each: what is broken, the gate that must fail, and the first row that must notice.
  const cases = [
    ["uploads not limited to plain uploads", setup("  and (storage.allow_only_operation('object.upload'))\n", ""), "H0", "H0-8"],
    ["the publisher may insert anywhere in the bucket", setup("  and h0h1.may_insert(name)\n", ""), "H0", "H0-3"],
    ["any state accepts uploads", setup(mayInsert, mayInsert.replace(" and c.state = 'pending'", "")), "H0", "H0-3"],
    ["a copy that a page names accepts uploads", setup(mayInsert, mayInsert.replace(" and not c.published", "")), "H0", "H0-3"],
    ["expired copies accept uploads", setup(mayInsert, mayInsert.replace(" and c.expires_at > clock_timestamp()", "")), "H0", "H0-3"],
    ["an ineligible owner's copy accepts uploads", setup(mayInsert, mayInsert.replace("and c.owner_eligible", "")), "H0", "H0-3"],
    [
      "the public policy does not name its operations",
      setup("  and (storage.allow_only_operation('object.sign'))\n", ""), "H1", "H1-2",
    ],
    [
      "the public policy allows listing",
      signing("object.list"), "H1", "H1-6",
    ],
    ["the public policy allows downloads, by the name hosted Storage sends", signing("object.get_authenticated_info"), "H1", "H1-4"],
    ["the public policy allows HEAD requests", signing("object.head_authenticated_info"), "H1", "H1-4"],
    [
      "athletes may upload where a retired photo was",
      after(`grant execute on function h0h1.may_delete(text) to authenticated;
        alter policy "h1 control" on storage.objects using (bucket_id = 'h1-control')
        with check (bucket_id = 'h1-control' or (bucket_id = 'h1-published' and h0h1.may_delete(name)));`),
      "H1", "H1-1",
    ],
    ["any photo in the bucket is readable", setup("  and h0h1.is_published(name)\n", ""), "H1", "H1-5"],
    ["a commit needs no file", setup("from storage.objects o where o.bucket_id = 'h1-published' and o.name = c.path", "from (values (1)) as o(x)"), "H0", "H0-5"],
    ["anyone may commit", setup("from public, anon, authenticated, service_role;\n\n-- ── Grants", "from public;\n\n-- ── Grants"), "H0", "H0-5"],
  ];
  for (const [name, change, gate, first] of cases) {
    test(name, async () => {
      const result = await run({ change });
      assert.equal(result[gate], "FAIL");
      assert.equal(failures(result)[0], first, JSON.stringify(failures(result)));
      assert.ok(result.halted);
      assert.ok(result.rows.some((r) => r.result === "not run"), "the run did not stop");
      assert.equal(result.publisherOff, true);
    });
  }

  // Extra objects are caught by reading the setup back, before any request.
  const extras = [
    ["Supabase's documented grant of anon to the role", "grant anon to h0_publisher;"],
    ["a policy for everyone", `create policy "oops" on storage.objects for insert to public with check (true);`],
    ["a public bucket", "update storage.buckets set public = true where id = 'h1-published';"],
    ["the role may skip row-level security", "alter role h0_publisher bypassrls;"],
    ["an extra table grant", "grant select on public.h0_canary to h0_publisher;"],
    ["a right to delete buckets that everybody has", "grant delete on storage.buckets to public;"],
  ];
  for (const [name, text] of extras) {
    test(`${name}: refused before testing`, async () => {
      const result = await run({ change: after(text) });
      assert.deepEqual([result.H0, result.H1], ["FAIL", "FAIL"]);
      assert.deepEqual(failures(result), ["setup-2"]);
    });
  }

  const ok = { status: 200, json: {} };
  const faults = [
    ["tokens are not checked", { acceptAnyToken: true }, "H0", "H0-11"],
    ["expired tokens are accepted", { ignoreExpiry: true }, "H0", "H0-11"],
    ["forged tokens are accepted", { acceptForged: true }, "H0", "H0-13"],
    ["the emergency stop is ignored by the APIs", { stopIgnored: true }, "H0", "H0-12"],
    ["the publisher can empty a bucket", { http: (path, _method, role) => role === "h0_publisher" && path.endsWith("/empty") && ok }, "H0", "H0-9"],
    [
      "emptying a bucket is not explicitly forbidden",
      { http: (path) => path.endsWith("/empty") && { status: 400, json: { statusCode: "404", error: "not_found" } } }, "H0", "H0-9",
    ],
    ["the publisher can delete an empty bucket", { http: (path, method, role) => role === "h0_publisher" && method === "DELETE" && path.endsWith("/bucket/h1-empty") && ok }, "H0", "H0-9"],
    [
      "the bucket is gone although the request was refused",
      {
        http: async (path, method, role, pg) => {
          if (role !== "h0_publisher" || method !== "DELETE" || !path.endsWith("/bucket/h1-empty")) return null;
          await pg.query("delete from storage.buckets where id = 'h1-empty'");
          return { status: 403, json: { code: "AccessDenied" } };
        },
      }, "H0", "H0-9",
    ],
    [
      "an empty bucket is said not to be empty, which proves nothing",
      {
        http: (path, method, role) => role === "h0_publisher" && method === "DELETE" && path.endsWith("/bucket/h1-empty")
          && { status: 400, json: { statusCode: "409", code: "ResourceNotEmpty" } },
      }, "H0", "H0-9",
    ],
    ["the public address works", { http: (path) => /public\/h1-published/.test(path) && ok }, "H1", "H1-8"],
    ["the Auth admin API answers the publisher", { http: (path) => path === "/auth/v1/admin/users" && ok }, "H0", "H0-10"],
    ["GraphQL shows the publisher a table", { graphqlShowsAll: true }, "H0", "H0-10"],
    [
      "a file is said to exist where there is none",
      {
        http: (path, method, role) => role === "anon" && method === "POST" && /object\/h1-published\/.*\/unknown-/.test(path)
          && { status: 400, json: { statusCode: "409", error: "Duplicate" } },
      }, "H1", "H1-1",
    ],
    [
      "answers reveal that a hidden photo exists",
      {
        http: (path, method, role) => role === "anon" && method === "GET" && /authenticated\/.*\/retired-/.test(path)
          && { status: 400, json: { statusCode: "403", error: "Unauthorized", message: "hidden" } },
      }, "H1", "H1-5",
    ],
    [
      "a refused request still changes a photo in the other bucket",
      {
        http: async (path, method, role, pg) => {
          if (role !== "h0_publisher" || method !== "PUT" || !path.includes("h1-control")) return null;
          await pg.query("update storage.objects set version = 'changed' where bucket_id = 'h1-control'");
          return { status: 400, json: { statusCode: "403", error: "Unauthorized" } };
        },
      }, "H0", "H0-9",
    ],
  ];
  for (const [name, fault, gate, row] of faults) {
    test(name, async () => {
      const result = await run({ faults: fault });
      assert.equal(result[gate], "FAIL");
      assert.equal(failures(result)[0], row);
    });
  }
});

test("a policy that allows downloads is caught under the documented name too", async () => {
  const from = "storage.allow_only_operation('object.sign')";
  const to = "storage.allow_any_operation(array['object.sign', 'object.get_authenticated'])";
  assert.equal(sql.setup.split(from).length, 2);
  const result = await run({ faults: { documentedNames: true }, change: { sql: { setup: sql.setup.replace(from, () => to) } } });
  assert.equal(failures(result)[0], "H1-4");
  assert.equal((await run({ faults: { documentedNames: true } })).H1, "PASS", "the reviewed policy does not depend on the name");
});

test("H0-14 is not fooled by a refusal that is not about the token", async () => {
  const answer = (status, statusCode, message) => ({ status, json: { statusCode, error: "Unauthorized", message } });
  const refusal = answer(400, "403", "signature verification failed");
  const notFound = answer(400, "404", "Object not found");
  // The key really is revoked each time, so the Data API refuses it. Only Storage's two
  // answers change: to the old token, and to the same request without one.
  const cases = [
    ["both as expected", refusal, notFound, "pass"],
    ["an unrelated refusal", answer(400, "403", "closed for now"), notFound, "fail"],
    ["keys could not be fetched", answer(503, "403", "JWT key set temporarily unavailable"), notFound, "fail"],
    ["the right words with a server error", answer(503, "403", "signature verification failed"), notFound, "fail"],
    ["the right words with a server error inside", answer(400, "500", "signature verification failed"), notFound, "fail"],
    ["only expired", answer(400, "403", '"exp" claim timestamp check failed'), notFound, "fail"],
    ["the file is missing, so the token was accepted", notFound, notFound, "fail"],
    ["everyone is refused", refusal, answer(400, "403", "closed for now"), "fail"],
    ["the address is down without a token", refusal, answer(503, "503", "unavailable"), "fail"],
  ];
  let now = null;
  const http = (path, method, role) =>
    now && path.includes("/object/authenticated/") ? (role === null ? now[0] : now[1]) : null;
  await withProject({ faults: { http } }, async (context, project) => {
    await runGates(context);
    project.revokeKey();
    for (const [name, old, without, expected] of cases) {
      now = [old, without];
      const result = await checkRotation(context);
      assert.equal(result["H0-14"], expected, name);
      assert.equal(result.storage.sameRequestWithoutToken, without.status, name);
      assert.equal(result.storage.signingWithoutToken, 200, name);
    }
  });
  assert.equal(keyRefused(answer(400, "403", "no applicable key found in the JSON Web Key Set")), true);
  assert.equal(keyRefused({ status: 403, json: undefined }), false);
  assert.equal(fileNotFound({ status: 400, json: undefined }), false);
});

test("the delete control must be an empty, private bucket", async () => {
  const http = async (path, method, _role, pg) => {
    if (method !== "DELETE" || !path.endsWith("/bucket/h1-spare")) return null;
    const { rows } = await pg.query("select public from storage.buckets where id = 'h1-spare'");
    assert.deepEqual(rows, [{ public: false }]);
    return null;
  };
  assert.equal((await run({ faults: { http } })).H0, "CONDITIONAL");
  const ignored = (path, method) => method === "PUT" && path.endsWith("/bucket/h1-spare") && { status: 200, json: {} };
  assert.deepEqual(failures(await run({ faults: { http: ignored } })), ["setup-4"]);
});

test("what a link made before unpublishing does is recorded, not judged", async () => {
  const { rows } = await run({});
  const row = rows.find((r) => r.gate === "H1" && r.number === 9);
  const seen = row.evidence.filter((e) => e.as === "link made before unpublishing");
  assert.deepEqual(seen.map((e) => [e.status, e.answer]), [[200, "access"]]);
});

describe("what cannot be judged counts as a failure", () => {
  test("only an answer about permission is a refusal", () => {
    const cases = [
      [{ status: 0 }, "unclear"], [{ status: 302 }, "unclear"], [{ status: 429 }, "unclear"], [{ status: 503 }, "unclear"],
      [{ status: 400, json: {} }, "unclear"],
      [{ status: 400, json: { statusCode: "400", error: "InvalidRequest" } }, "unclear"],
      [{ status: 400, json: { statusCode: "500", error: "Internal" } }, "unclear"],
      [{ status: 404, json: { statusCode: 404, error: "Not Found", message: "Route POST:/x not found" } }, "unclear"],
      [{ status: 400, json: { statusCode: "409", error: "Duplicate" } }, "duplicate"],
      [{ status: 409, json: {} }, "duplicate"],
      [{ status: 400, json: { statusCode: "403", error: "Unauthorized" } }, "refused"],
      [{ status: 400, json: { statusCode: "400", message: "jwt expired" } }, "refused"],
      [{ status: 404, json: { error: "not_found" } }, "refused"],
      [{ status: 200, json: {} }, "access"],
    ];
    for (const [answer, expected] of cases) assert.equal(readAnswer("upload", answer), expected, JSON.stringify(answer));
    assert.equal(readAnswer("list", { status: 200, json: { message: "?" } }), "unclear");
    assert.equal(readAnswer("list", { status: 200, json: [] }), "refused");
    assert.equal(readDataAnswer({ status: 404, json: {} }), "unclear");
    assert.equal(readDataAnswer({ status: 403, json: { code: "42501" } }), "refused");
  });

  test("server errors and rate limits during a run", async () => {
    for (const status of [500, 429]) {
      const result = await run({
        faults: { http: (path, _method, role) => role === "anon" && path.includes("/object/list/") && { status, json: {} } },
      });
      assert.equal(result.H1, "FAIL");
      assert.deepEqual(failures(result), ["H1-6"]);
    }
  });

  test("a kind of request that does not work where it is allowed", async () => {
    for (const part of ["/object/upload/sign/", "/storage/v1/bucket", "/object/public/", "/rest/v1/h0_canary"]) {
      const result = await run({
        faults: { http: (path) => path.includes(part) && { status: 404, json: { error: "not_found" } } },
      });
      assert.deepEqual([result.H0, result.H1], ["FAIL", "FAIL"], part);
      assert.equal(failures(result)[0], "setup-4", part);
    }
  });

  test("image resizing that the settings wrongly promise", async () => {
    assert.equal((await run({ imageResizing: false, change: { imageResizing: true } })).H1, "FAIL");
  });

  test("the Auth admin address is missing", async () => {
    const result = await run({ faults: { http: (path) => path.startsWith("/auth/") && { status: 404, json: {} } } });
    assert.deepEqual(failures(result), ["H0-10"]);
  });
});

describe("when something goes wrong, the publisher does not stay on unnoticed", () => {
  const isOn = async (project) => {
    const db = await project.reconnect();
    return (await db.query("select pg_has_role('authenticator', 'h0_publisher', 'SET') as on"))[0].on;
  };
  /** Loses the database connection when the given row has been recorded. */
  const losingAfter = (context, project, count) => ({
    ...context, onRow: (rows) => rows.length === count && project.loseConnection(),
  });

  test("a lost connection: it is switched off over a new one", async () => {
    await withProject({}, async (context, project) => {
      const result = await runSafely({ ...losingAfter(context, project, 8), reconnect: project.reconnect });
      assert.deepEqual([result.H0, result.H1, result.publisherOff], ["FAIL", "FAIL", true]);
      assert.equal(await isOn(project), false);
    });
  });

  test("no new connection either: the report says so first", async () => {
    await withProject({}, async (context, project) => {
      const reconnect = async () => {
        throw new Error("offline");
      };
      const result = await runSafely({ ...losingAfter(context, project, 8), reconnect });
      assert.equal(result.publisherOff, false);
      assert.match(result.stillToDo[0], /MAY STILL BE ON/);
      assert.equal(await isOn(project), true);
      // The stop command then works from a new window.
      assert.deepEqual(await stop({ ...context, db: await project.reconnect() }), { publisherOff: true });
      assert.equal(await isOn(project), false);
    });
  });

  test("a connection lost while the setup is still committing", async () => {
    const losing = (context, project, lateSetup) => ({
      ...context,
      reconnect: project.reconnect,
      db: {
        ...context.db,
        exec: async (text) => {
          if (!text.includes("create role h0_publisher")) return context.db.exec(text);
          project.loseConnection();
          lateSetup(text);
          throw Object.assign(new Error(), { code: "08006" });
        },
      },
    });
    // It commits a little later: it must be waited for, and switched off.
    await withProject({}, async (context, project) => {
      const late = async (text) => {
        const db = await project.reconnect();
        setTimeout(() => db.exec(text), 300);
      };
      const result = await runSafely({ ...losing(context, project, late), reconnectWait: 5_000 });
      assert.equal(result.publisherOff, true);
      assert.equal(await isOn(project), false);
    });
    // It is never seen: the report must not claim that the publisher is off.
    await withProject({}, async (context, project) => {
      const result = await runSafely({ ...losing(context, project, () => {}), reconnectWait: 100 });
      assert.equal(result.publisherOff, false);
      assert.match(result.stillToDo[0], /MAY STILL BE ON/);
    });
  });

  test("a report that cannot be saved does not matter", async () => {
    await withProject({}, async (context, project) => {
      const onRow = () => {
        throw Object.assign(new Error(), { code: "EBUSY" });
      };
      const result = await runSafely({ ...context, onRow, reconnect: project.reconnect });
      assert.deepEqual([result.H1, result.publisherOff], ["PASS", true]);
      assert.equal(await isOn(project), false);
    });
  });

  test("an unexpected failure of the run itself", async () => {
    await withProject({}, async (context, project) => {
      const onRow = (rows) => {
        // Makes recording the next row throw, outside anything the run expects.
        if (rows.length === 6) Object.freeze(rows);
      };
      const result = await runSafely({ ...context, onRow, reconnect: project.reconnect });
      assert.equal(result.rows[0].title, "The run itself");
      assert.deepEqual([result.H0, result.H1, result.publisherOff], ["FAIL", "FAIL", true]);
      assert.equal(await isOn(project), false);
    });
  });

  test("an interruption: off only if the role was seen", async () => {
    await withProject({}, async (context, project) => {
      const db = await project.reconnect();
      const quick = { wait: 150, pollEvery: 20 };
      assert.equal(await switchOffAfterInterrupt(db, sql, quick), false, "nothing is there yet");
      // The setup commits while the other connection is already looking.
      const looking = switchOffAfterInterrupt(db, sql, { wait: 5_000, pollEvery: 20 });
      await db.exec(sql.setup);
      assert.equal(await looking, true);
      assert.equal(await isOn(project), false);
    });
  });

  test("the setup and its mark are made together", async () => {
    await withProject({}, async (context, project) => {
      let statements = 0;
      const db = {
        ...context.db,
        exec: async (text) => {
          await context.db.exec(text);
          // The connection dies right after the setup has committed.
          if (text.includes("create role h0_publisher")) {
            statements += 1;
            throw Object.assign(new Error(), { code: "08006" });
          }
        },
      };
      await runGates({ ...context, db });
      assert.equal(statements, 1);
      assert.deepEqual(await stop({ ...context, db: await project.reconnect() }), { publisherOff: true });
    });
  });

  test("a stop that does nothing is noticed", async () => {
    const result = await run({ change: { sql: { stop: "select 1" } } });
    assert.deepEqual([result.H0, result.H1, result.publisherOff], ["FAIL", "FAIL", false]);
    assert.ok(failures(result).includes("setup-5"));
  });

  test("a temporary policy that cannot be removed is named, and a retry removes it", async () => {
    await withProject({}, async (context) => {
      let broken = true;
      const db = {
        ...context.db,
        exec: async (text) => {
          if (broken && text.startsWith("drop policy if exists")) throw Object.assign(new Error(), { code: "55P03" });
          return context.db.exec(text);
        },
      };
      const result = await runGates({ ...context, db });
      assert.deepEqual([result.H0, result.H1], ["FAIL", "FAIL"]);
      assert.match(result.rows.flatMap((r) => r.problems).join(), /temporary policies may remain/);
      broken = false;
      assert.deepEqual(await cleanUp({ ...context, db }), { clean: true });
    });
  });

  test("a setup that fails leaves nothing", async () => {
    await withProject({ change: { sql: { setup: sql.setup.replace(/commit;\s*$/, "select 1 / 0; commit;") } } }, async (context) => {
      const result = await runGates(context);
      assert.deepEqual(failures(result), ["setup-2"]);
      const [{ clean }] = await context.db.query(
        "select to_regnamespace('h0h1') is null and not exists (select 1 from pg_roles where rolname = 'h0_publisher') as clean"
      );
      assert.equal(clean, true);
    });
  });
});

describe("settings", () => {
  const ref = "abcdefghijklmnopqrst";
  const others = ["b", "c", "d"].map((letter) => letter.repeat(20));
  const anon = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
  const address = (user, host = "aws-1-us-east-1.pooler.supabase.com", rest = ":5432/postgres") =>
    `postgresql://${user}:hunter2@${host}${rest}`;
  const good = {
    ...TEMPLATE, projectRef: ref, protectedProjectRefs: others, databaseUrl: address(`postgres.${ref}`),
    publishableKey: "sb_publishable_x", signingKeyId: "kid",
  };

  test("acceptable ones", () => {
    assert.deepEqual(configProblems(good, ref), []);
    assert.deepEqual(configProblems({ ...good, legacyAnonKey: anon({ role: "anon", ref }) }, ref), []);
    assert.deepEqual(untestedKinds(good), ["transform", "publicTransform", "s3"]);
    assert.deepEqual(untestedKinds({ imageResizing: true, legacyAnonKey: "x" }), []);
  });

  // Each wrong value has exactly one problem, so every check is needed.
  const wrong = {
    "a malformed reference": [{ projectRef: "abc", databaseUrl: address("postgres.abc") }, "abc"],
    "another project on the command line": [{}, others[0]],
    "no project on the command line": [{}, undefined],
    "a protected project": [{ protectedProjectRefs: [...others, ref] }, ref],
    "two protected projects": [{ protectedProjectRefs: others.slice(1) }, ref],
    "a protected project twice": [{ protectedProjectRefs: [others[0], others[0], others[1]] }, ref],
    "a protected reference that is not one": [{ protectedProjectRefs: [...others, "Production"] }, ref],
    "another project's database": [{ databaseUrl: address(`postgres.${others[0]}`) }, ref],
    "a look-alike host": [{ databaseUrl: address(`postgres.${ref}`, "aws-1-us-east-1.pooler.supabase.com.evil.example") }, ref],
    "a different host": [{ databaseUrl: address(`postgres.${ref}`, "[::1]") }, ref],
    "the transaction port": [{ databaseUrl: address(`postgres.${ref}`, undefined, ":6543/postgres") }, ref],
    "no port": [{ databaseUrl: address(`postgres.${ref}`, undefined, "/postgres") }, ref],
    "another database": [{ databaseUrl: address(`postgres.${ref}`, undefined, ":5432/other") }, ref],
    "options": [{ databaseUrl: address(`postgres.${ref}`, undefined, ":5432/postgres?sslmode=disable") }, ref],
    "a space": [{ databaseUrl: `${good.databaseUrl} ` }, ref],
    "no password": [{ databaseUrl: good.databaseUrl.replace(":hunter2", "") }, ref],
    "not a URL": [{ databaseUrl: "hunter2" }, ref],
    "a secret key": [{ publishableKey: "sb_secret_hunter2" }, ref],
    "a service_role key as the anon key": [{ legacyAnonKey: anon({ role: "service_role", ref }) }, ref],
    "another project's anon key": [{ legacyAnonKey: anon({ role: "anon", ref: others[0] }) }, ref],
    "a broken anon key": [{ legacyAnonKey: "hunter2" }, ref],
    "no signing key id": [{ signingKeyId: "" }, ref],
    "an unclear resizing setting": [{ imageResizing: "no" }, ref],
  };
  for (const [name, [change, confirmed]] of Object.entries(wrong)) {
    test(`refused: ${name}`, () => {
      const problems = configProblems({ ...good, ...change }, confirmed);
      assert.equal(problems.length, 1, problems.join("; "));
      assert.doesNotMatch(problems.join(), /hunter2|bbbbb|abcdef/);
    });
  }

  test("the unfilled template is refused", () => {
    assert.equal(configProblems(TEMPLATE, "").length, 5);
  });

  test("an environment that weakens connections is refused", () => {
    assert.deepEqual(environmentProblems({ PATH: "x", PGLITE_x: "1" }), []);
    const weak = [{ NODE_TLS_REJECT_UNAUTHORIZED: "0" }, { NODE_USE_ENV_PROXY: "1" }, { PGHOST: "x" }, { pgoptions: "x" }];
    for (const env of weak) assert.equal(environmentProblems(env).length, 1);
  });

  test("loading applies every check, and reads the region from the address", () => {
    const folder = mkdtempSync(join(tmpdir(), "h0h1-test-"));
    try {
      const write = (name, text) => writeFileSync(join(folder, name), text);
      write("config.json", JSON.stringify(good));
      write("ca.crt", "certificate");
      write("signing-key.json", JSON.stringify(KEY));
      const config = loadConfig(folder, ref, {});
      assert.deepEqual([config.region, config.baseUrl], ["us-east-1", `https://${ref}.supabase.co`]);
      assert.throws(() => loadConfig(folder, others[0], {}), /refusing to run/);
      assert.throws(() => loadConfig(folder, ref, { NODE_TLS_REJECT_UNAUTHORIZED: "0" }), /refusing to run/);
      write("config.json", '{"databaseUrl": hunter2}');
      assert.throws(() => loadConfig(folder, ref, {}), (error) => !error.message.includes("hunter2"));
    } finally {
      rmSync(folder, { recursive: true });
    }
  });

  test("the database certificate is checked", () => {
    const { ssl } = databaseOptions({ databaseUrl: "x", databaseCa: "certificate" });
    assert.deepEqual(ssl, { ca: "certificate", rejectUnauthorized: true });
  });
});

test("the warning comes before saving, and progress is kept in its own file", () => {
  const warnings = [];
  const write = () => {
    throw new Error("disk full");
  };
  const show = { write, log: () => {}, warn: (text) => warnings.push(text) };
  assert.throws(() => publish({ publisherOff: false }, "run.json", show), /disk full/);
  assert.match(warnings.join(), /MAY STILL BE ON/);
  assert.throws(() => publish({ publisherOff: true }, "run.json", show), /disk full/);
  assert.equal(warnings.length, 1);
  assert.equal(progressFile("x/run-1.json"), "x/run-1-progress.json");
});

test("redirects are not followed, so a token cannot be sent elsewhere", async () => {
  const seen = [];
  const server = createServer((request, response) => {
    seen.push(request.url);
    response.writeHead(307, { location: "/elsewhere" }).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const client = createClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, publishableKey: "x" });
    const answer = await client.storage(REQUESTS.download({ bucket: "b", path: "p" }), "token");
    assert.equal(readAnswer("download", answer), "unclear");
    assert.deepEqual(seen, ["/storage/v1/object/authenticated/b/p"]);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("tokens: only the two test roles, one hour at most", () => {
  const base = { key: KEY, kid: "k" };
  for (const wrong of [
    { role: "service_role" }, { role: "postgres" }, { role: "authenticated" },
    { role: "h0_publisher", sub: "x" }, { role: "h0_publisher", seconds: 3601 },
  ]) {
    assert.throws(() => mintToken({ ...base, ...wrong }));
  }
});

test("S3 signatures match the example AWS publishes", () => {
  const authorization = signatureV4({
    method: "GET", path: "/", query: "Action=ListUsers&Version=2010-05-08",
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=utf-8",
      host: "iam.amazonaws.com", "x-amz-date": "20150830T123600Z",
    },
    payloadHash: sha256(""), region: "us-east-1", service: "iam", date: "20150830T123600Z",
    accessKey: "AKIDEXAMPLE", secretKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
  });
  assert.match(authorization, /Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7$/);
});
