/**
 * Tests the H0/H1 runner against a local stand-in. No network beyond this machine, no
 * secret, no hosted project. A green run here says the runner works and notices broken
 * permissions. It says nothing about Supabase.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { configProblems, TEMPLATE } from "./config.mjs";
import { startFakeSupabase } from "./fake-supabase.mjs";
import { checkRotation, cleanUp, runGates } from "./gates.mjs";
import { createClient, readAnswer, sha256, signatureV4 } from "./requests.mjs";
import { loadSql } from "./run.mjs";
import { mintToken, newSigningKey } from "./tokens.mjs";

const KEY = newSigningKey();
const sql = loadSql();

async function withProject({ featuresOff = [], faults = {}, change = {} }, work) {
  const project = await startFakeSupabase({ signingKey: KEY, featuresOff, faults });
  const config = {
    baseUrl: project.baseUrl, projectRef: "a".repeat(20), region: "us-east-1",
    publishableKey: "sb_publishable_test", signingKey: KEY, signingKeyId: KEY.kid,
    featuresOff: change.declaredOff ?? featuresOff,
  };
  const context = {
    config, db: project.db, client: createClient(config, { timeout: 2_000 }),
    sql: { ...sql, ...change.sql }, stopWithin: 300, pollEvery: 50,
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

describe("a correct project", () => {
  test("H1 passes, H0 is conditional, and rotation and cleanup work", async () => {
    await withProject({}, async (context, project) => {
      const result = await runGates(context);
      assert.deepEqual(result.rows.filter((r) => r.result !== "pass"), []);
      assert.equal(result.H1, "PASS");
      assert.equal(result.H0, "CONDITIONAL");
      assert.equal(result.rows.length, 4 + 10 + 13);
      assert.equal(result.stillToDo.length, 2);

      // The report must be safe to show.
      const text = JSON.stringify(result);
      assert.doesNotMatch(text, /eyJ|token=|127\.0\.0\.1|sb_publishable|[0-9a-f]{8}-[0-9a-f]{4}-/);

      // The publisher is off afterwards.
      const [{ on }] = await context.db.query("select pg_has_role('authenticator', 'h0_publisher', 'SET') as on");
      assert.equal(on, false);

      assert.equal((await checkRotation(context))["H0-14"], "fail", "the old key still works");
      project.revokeKey();
      assert.equal((await checkRotation(context))["H0-14"], "pass");
    });
    await withProject({}, async (context) => {
      await runGates(context);
      assert.deepEqual(await cleanUp(context), { clean: true });
      assert.equal((await runGates(context)).H1, "PASS", "a cleaned project can be used again");
    });
  });

  test("features that are off are reported as still to test", async () => {
    const result = await run({ featuresOff: ["transform", "s3"] });
    assert.equal(result.H1, "PASS");
    assert.equal(result.stillToDo.filter((text) => text.startsWith("repeat")).length, 2);
  });
});

describe("a project with a mistake never passes", () => {
  const setup = (from, to) => {
    assert.equal(sql.setup.split(from).length, 2, from);
    return { sql: { setup: sql.setup.replace(from, () => to), verify: sql.verify } };
  };
  const operation = (name) => `  and (storage.allow_only_operation('${name}'))\n`;
  const after = (text) => ({ sql: { setup: sql.setup.replace(/commit;\s*$/, `${text}\ncommit;`) } });

  // Each: what is broken, the gate that must fail, and the first row that must notice.
  const cases = [
    ["uploads not limited to plain uploads", setup(operation("object.upload"), ""), "H0", "H0-8"],
    ["the publisher may insert anywhere in the bucket", setup("  and h0h1.may_insert(name)\n", ""), "H0", "H0-3"],
    [
      "the public policy does not name its operations",
      setup("  and (storage.allow_any_operation(array['object.get_authenticated', 'object.sign']))\n", ""), "H1", "H1-2",
    ],
    [
      "the public policy allows listing",
      setup("array['object.get_authenticated', 'object.sign']", "array['object.get_authenticated', 'object.sign', 'object.list']"),
      "H1", "H1-6",
    ],
    ["any photo in the bucket is readable", setup("  and h0h1.is_published(name)\n", ""), "H1", "H1-5"],
    ["expired copies accept uploads", setup("and c.owner_eligible and c.expires_at > clock_timestamp()\n  )", "and c.owner_eligible\n  )"), "H0", "H0-3"],
    ["anyone may commit", setup("from public, anon, authenticated, service_role;\n\n-- ── Grants", "from public;\n\n-- ── Grants"), "H0", "H0-5"],
  ];
  for (const [name, change, gate, first] of cases) {
    test(name, async () => {
      const result = await run({ change });
      assert.equal(result[gate], "FAIL");
      assert.equal(failures(result)[0], first, JSON.stringify(failures(result)));
      assert.ok(result.halted);
      assert.ok(result.rows.some((r) => r.result === "not run"), "the run did not stop");
    });
  }

  // Extra objects are caught by reading the setup back, before any request.
  const extras = [
    ["Supabase's documented grant of anon to the role", "grant anon to h0_publisher;"],
    ["a policy for everyone", `create policy "oops" on storage.objects for insert to public with check (true);`],
    ["a public bucket", "update storage.buckets set public = true where id = 'h1-published';"],
    ["the role may skip row-level security", "alter role h0_publisher bypassrls;"],
    ["an extra table grant", "grant select on public.h0_canary to h0_publisher;"],
  ];
  for (const [name, text] of extras) {
    test(`${name}: refused before testing`, async () => {
      const result = await run({ change: after(text) });
      assert.deepEqual([result.H0, result.H1], ["FAIL", "FAIL"]);
      assert.deepEqual(failures(result), ["setup-2"]);
    });
  }

  const faults = [
    ["tokens are not checked", { acceptAnyToken: true }, "H0", "H0-11"],
    ["expired tokens are accepted", { ignoreExpiry: true }, "H0", "H0-11"],
    ["the emergency stop does nothing", { stopIgnored: true }, "H0", "H0-12"],
    [
      "the public address works",
      { http: (path) => path.includes("/object/public/") && { status: 200, json: {} } }, "H1", "H1-8",
    ],
    [
      "the Auth admin API answers the publisher",
      { http: (path) => path === "/auth/v1/admin/users" && { status: 200, json: { users: [] } } }, "H0", "H0-10",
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

describe("what cannot be judged counts as a failure", () => {
  test("server errors, rate limits and no answer", async () => {
    for (const status of [500, 429]) {
      const result = await run({
        faults: { http: (path, _method, role) => role === "anon" && path.includes("/object/list/") && { status, json: {} } },
      });
      assert.equal(result.H1, "FAIL");
      assert.deepEqual(failures(result), ["H1-6"]);
    }
    assert.equal(readAnswer("upload", { status: 0 }), "unclear");
    assert.equal(readAnswer("download", { status: 302 }), "unclear");
    assert.equal(readAnswer("list", { status: 200, json: { message: "?" } }), "unclear");
  });

  test("a kind of request with no working control", async () => {
    const result = await run({
      faults: { http: (path) => path.includes("/object/upload/sign/") && { status: 400, json: {} } },
    });
    assert.deepEqual([result.H0, result.H1], ["FAIL", "FAIL"]);
    assert.deepEqual(failures(result), ["setup-4", "H1-3", "H0-8", "H0-9"]);
  });

  test("a feature declared off that is on, or on that is off", async () => {
    assert.equal((await run({ change: { declaredOff: ["s3"] } })).H1, "FAIL");
    assert.equal((await run({ featuresOff: ["s3"], change: { declaredOff: [] } })).H1, "FAIL");
  });

  test("a project that is not empty is left alone", async () => {
    await withProject({ faults: { before: "create table public.someone_elses (id int)" } }, async (context) => {
      const result = await runGates(context);
      assert.deepEqual([result.H0, result.H1], ["FAIL", "FAIL"]);
      assert.deepEqual(failures(result), ["setup-1"]);
      const [{ made }] = await context.db.query("select to_regnamespace('h0h1') is not null as made");
      assert.equal(made, false);
    });
  });
});

describe("settings", () => {
  const ref = "abcdefghijklmnopqrst";
  const others = ["b", "c", "d"].map((letter) => letter.repeat(20));
  const good = {
    ...TEMPLATE, projectRef: ref, protectedProjectRefs: others, region: "us-east-1",
    databaseUrl: `postgresql://postgres.${ref}:pw@aws-0-us-east-1.pooler.supabase.com:5432/postgres`,
    publishableKey: "sb_publishable_x", signingKeyId: "kid",
  };

  test("acceptable ones", () => {
    assert.deepEqual(configProblems(good, ref), []);
    const direct = { ...good, databaseUrl: `postgresql://postgres:pw@db.${ref}.supabase.co:5432/postgres` };
    assert.deepEqual(configProblems(direct, ref), []);
  });

  test("everything else is refused, without repeating the value", () => {
    const bad = [
      TEMPLATE,
      { ...good, projectRef: others[0] },
      { ...good, protectedProjectRefs: [...others, ref] },
      { ...good, protectedProjectRefs: others.slice(1) },
      { ...good, protectedProjectRefs: [others[0], others[0], others[1]] },
      { ...good, databaseUrl: `postgresql://postgres:hunter2@db.${others[0]}.supabase.co:5432/postgres` },
      { ...good, databaseUrl: `postgresql://postgres.${others[0]}:hunter2@aws-0-us-east-1.pooler.supabase.com/postgres` },
      { ...good, databaseUrl: `postgresql://postgres:hunter2@db.${ref}.supabase.co.evil.example/postgres` },
      { ...good, databaseUrl: `${good.databaseUrl}?sslmode=disable` },
      { ...good, databaseUrl: good.databaseUrl.replace("5432", "6543") },
      { ...good, publishableKey: "sb_secret_hunter2" },
      { ...good, publishableKey: "eyJhunter2" },
      { ...good, featuresOff: ["list"] },
    ];
    for (const config of bad) {
      const problems = configProblems(config, ref);
      assert.ok(problems.length > 0, JSON.stringify(config));
      assert.doesNotMatch(problems.join(), /hunter2|bbbbb/);
    }
    assert.ok(configProblems(good, others[0]).length > 0);
    assert.ok(configProblems(good, undefined).length > 0);
  });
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
