/**
 * check-migration-cutover.mjs, on this repository and on made-up ones. It runs in CI as part of
 * `npm test`, so a migration without the cutover check fails there.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cutoverProblems, M1_VERSION, prerequisiteProblems, statementsOf } from "./check-migration-cutover.mjs";

const root = resolve(import.meta.dirname, "..");
const GOOD = "-- M1b\nbegin;\nselect private.require_cutover('m1b');\ncreate policy p on storage.objects for select using (true);\ncommit;\n";

test("this repository passes, as the program and as the function", () => {
  assert.deepEqual(cutoverProblems(root), []);
  const run = spawnSync(process.execPath, [join(root, "scripts/check-migration-cutover.mjs")], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /approves nothing/);
});

describe("a project with migrations after M1", () => {
  let folder;
  const at = (name) => join(folder, "supabase/migrations", name);
  const M1 = `${M1_VERSION}_m1.sql`;
  before(() => {
    folder = mkdtempSync(join(tmpdir(), "cutover-"));
    for (const path of ["supabase/migrations", "db/m1"]) cpSync(join(root, path), join(folder, path), { recursive: true });
    for (const name of readdirSync(join(folder, "supabase/migrations"))) if (name.includes("guardian")) rmSync(at(name));
    const files = readdirSync(join(folder, "db/m1")).filter((name) => name.endsWith(".sql")).sort();
    writeFileSync(at(M1), files.map((name) => readFileSync(join(folder, "db/m1", name), "utf8")).join("\n"));
  });
  after(() => rmSync(folder, { recursive: true, force: true }));
  /** The problems while `files` are there too. */
  const having = (files, work = () => cutoverProblems(folder)) => {
    const kept = Object.keys(files).map((name) => [name, existsSync(at(name)) ? readFileSync(at(name)) : undefined]);
    const put = (name, text) => (text === undefined ? rmSync(at(name)) : writeFileSync(at(name), text));
    for (const [name, text] of Object.entries(files)) put(name, text);
    try {
      return work();
    } finally {
      for (const [name, text] of kept) put(name, text);
    }
  };

  test("M1 itself passes as exactly the tested files, and one that asks passes after it", () => {
    assert.deepEqual(cutoverProblems(folder), []);
    assert.deepEqual(having({ "20270101000000_m1b.sql": GOOD }), []);
    assert.match(having({ [M1]: `${readFileSync(at(M1), "utf8")}\nselect 1;` })[0], /not exactly the db\/m1 files/);
    assert.equal(having({ [`${M1_VERSION}_again.sql`]: "select 1;" }).length, 2);
  });

  test("one that does not ask fails, whatever it is about, and the program says so", () => {
    for (const text of ["create policy p on storage.objects for select using (true);", "create table public.unrelated (id int);", "", "-- nothing"]) {
      assert.ok(having({ "20270101000000_x.sql": text }).length > 0, text);
    }
    const run = having({ "20270101000000_x.sql": "select 1;" }, () =>
      spawnSync(process.execPath, [join(root, "scripts/check-migration-cutover.mjs"), folder], { encoding: "utf8" }));
    assert.equal(run.status, 1);
    assert.match(run.stderr, /20270101000000_x\.sql: the first statement must be/);
  });

  test("the candidate M1b, as it is, would be refused", () => {
    for (const name of ["m1b.sql", "m1b-r.sql"]) {
      const problems = having({ "20270101000000_m1b.sql": readFileSync(join(root, "docs/proposals/h1-d", name), "utf8") });
      assert.match(problems.join("\n"), /second statement must be/, name);
    }
  });

  test("the guardian migrations need it once M1 is there", () => {
    const name = "20261013000001_guardian_bearer_peek_redeem.sql";
    const text = readFileSync(join(root, "supabase/migrations", name), "utf8");
    assert.match(having({ [name]: text }).join("\n"), /first statement must be/);
    assert.deepEqual(having({ [name]: text, [M1]: undefined }), []);
  });

  test("before M1, or with another name, nothing gets by", () => {
    assert.match(having({ "20270101000000_m1b.sql": GOOD, [M1]: undefined })[0], /comes before M1/);
    assert.match(having({ "20260101000000_early.sql": GOOD })[0], /version before M1/);
    for (const name of ["early.sql", "20270101000000_x.SQL", "20270101000000-x.sql"]) {
      assert.match(having({ [name]: GOOD })[0], /not a plain migration/, name);
    }
    mkdirSync(at("nested"));
    try {
      assert.match(cutoverProblems(folder)[0], /not a plain migration/);
    } finally {
      rmSync(at("nested"), { recursive: true });
    }
  });
});

describe("what counts as asking", () => {
  const body = (sql) => GOOD.replace("create policy p on storage.objects for select using (true);", () => sql);

  test("comments, case and line ends do not matter", () => {
    for (const text of [GOOD, GOOD.replaceAll("\n", "\r\n"), "/* a /* nested */ note */ BEGIN; -- x\nSELECT private.require_cutover('m1b') ; select 1; COMMIT;",
      body("create function public.f() returns void language plpgsql as $f$ begin perform 1; commit_x; end; $f$;"), body("select 'begin; it''s'; select E'a\\'; rollback;'; select \"a;b\";")]) {
      assert.deepEqual(prerequisiteProblems(text), [], text);
    }
  });

  for (const [name, text] of [
    ["only in a comment", GOOD.replace("select private", "-- select private")],
    ["in a block comment", GOOD.replace("select private.require_cutover('m1b');", "/* select private.require_cutover('m1b'); */")],
    ["in a string", GOOD.replace("select private.require_cutover('m1b');", "select 'private.require_cutover(''m1b'')';")],
    ["in a function nobody calls", GOOD.replace("select private.require_cutover('m1b');", "do $$ begin if false then perform private.require_cutover('m1b'); end if; end $$;")],
    ["with a condition", GOOD.replace("('m1b');", "('m1b') where false;")],
    ["for another schema", GOOD.replace("private.require", "public.require")],
    ["with a label from elsewhere", GOOD.replace("'m1b'", "(select label from private.project_state)")],
    ["after a change", GOOD.replace("select private", "drop table public.x;\nselect private")],
    ["without a transaction", GOOD.replace("begin;\n", "").replace("commit;\n", "")],
    ["in a transaction of its own", GOOD.replace("('m1b');", "('m1b');\ncommit;\nbegin;")],
    ["and then undone", body("rollback; begin;")],
    ["and then ended with END", body("end; drop table public.x; begin;")],
    ["and then ended by psql", body("\\c other")],
    ["and changes that follow the commit", `${GOOD}drop table public.x;`],
    ["and an unfinished last statement", GOOD.replace("commit;\n", "commit")],
    ["and an open string", body("select 'x;")],
    ["and an open comment", `${GOOD}/* `],
    ["and an open dollar quote", body("do $x$ begin end $y$;")],
    ["and a name written in escapes", body('drop table U&"\\0070ublic".x;')],
    ["and then clears it", body("select private.clear_cutover('m1b');")],
    ["and then clears it from a string", body("do $$ begin execute 'select private.clear_cutover(''m1b'')'; end $$;")],
    ["and then switches a guard off", body("alter table public.account_deletions disable /* x */ trigger all;")],
    ["and then skips the triggers", body("set local session_replication_role = 'replica';")],
    ["and then drops a guard", body("drop trigger guard_account_deletion on public.account_deletions;")],
    ["and then replaces the check", body("create or replace function private.require_cutover(p text) returns void language sql as 'select';")],
    ["and then claims to be one of the functions", body("select set_config('athlesite.account_deletion', 'change', true);")],
  ]) {
    test(`not ${name}`, () => assert.ok(prerequisiteProblems(text).length > 0));
  }

  test("statements are split as PostgreSQL splits them", () => {
    assert.deepEqual(statementsOf("select $a$;$b$;$a$; select a$b$c from t;;\nselect 1/*;*/+1;"), ["select $a$;$b$;$a$", "select a$b$c from t", "select 1 +1"]);
  });
});
