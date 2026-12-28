/**
 * The static SQL checks of check-draft-storage-policies.mjs. They need nothing of the hosted runner, so
 * they run wherever `npm test` does. Passing approves no SQL.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  assemblyProblems, hashOf, policyProblems, readAssembledMigration, readBaseline, readReviewed, readReviewedStorage,
  reviewProblems, sqlNamingTheBucket, sqlTouchingStorage, storageProblems, unapprovedProblems,
} from "./check-draft-storage-policies.mjs";

const root = resolve(import.meta.dirname, "..");

describe("H1D-09: comments and permission helpers do not slip past the guard", () => {
  test("flags each of them, and leaves unrelated SQL alone", () => {
    const folder = mkdtempSync(join(tmpdir(), "h1d-"));
    try {
      mkdirSync(join(folder, "supabase"), { recursive: true });
      const flagged = {
        "a.sql": "create policy p on storage/* c */.objects for select using (true);",
        "b.sql": "create policy p on storage -- c\n . objects for select using (true);",
        "c.sql": "create or replace function public.participation_allows_retention() returns boolean language sql as 'select true';",
        "d.sql": "create or replace function private.owner_eligible(p uuid) returns boolean language sql as 'select true';",
        "e.sql": "create or replace function /* c */ auth.uid() returns uuid language sql as 'select null';",
        "f.sql": "alter role authenticated bypassrls;",
        "g.sql": "grant service_role to authenticated;",
        "h.sql": "select '/*'; drop policy p on storage.objects; select '*/';",
      };
      const ignored = { "y.sql": "grant select on public.things to anon;", "z.sql": "create table public.things (id int);" };
      for (const [name, text] of Object.entries({ ...flagged, ...ignored })) writeFileSync(join(folder, "supabase", name), text);
      assert.deepEqual(sqlTouchingStorage(folder).map((f) => f.file.split("/").pop()), Object.keys(flagged));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("the static draft-bucket check", () => {
  test("11: deployable SQL touching Storage must be reviewed even if it never names the bucket", () => {
    const listed = readReviewedStorage(root);
    assert.deepEqual(storageProblems(sqlTouchingStorage(root), listed), []);
    const folder = mkdtempSync(join(tmpdir(), "h1d-"));
    try {
      mkdirSync(join(folder, "supabase/migrations"), { recursive: true });
      const write = (name, text) => writeFileSync(join(folder, "supabase/migrations", name), text);
      write("a.sql", "create policy p on storage.objects for select using (bucket_id like 'athlete-media%');");
      write("b.sql", 'drop policy r on "storage"."objects";');
      write("c.sql", "set search_path to storage; create policy q on objects for select using (true);");
      write("d.sql", "create table public.unrelated (id int);");
      const found = sqlTouchingStorage(folder);
      assert.deepEqual(found.map((f) => f.file.split("/").pop()), ["a.sql", "b.sql", "c.sql"]);
      assert.equal(storageProblems(found, []).length, 3);
      assert.deepEqual(storageProblems(found, found), []);
      write("a.sql", "-- storage.objects, edited");
      assert.match(storageProblems(sqlTouchingStorage(folder), found).join("\n"), /changed since/);
      assert.match(storageProblems([], found).join("\n"), /not found/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  const reviewed = readReviewed(root);

  test("the repository passes it, and nothing deployable names the bucket", () => {
    const found = sqlNamingTheBucket(root);
    assert.deepEqual(policyProblems(found, reviewed), []);
    assert.ok(found.every((f) => f.file.startsWith("docs/proposals/h1-d/")));
    assert.ok(reviewed.every((f) => f.deployable === false));
  });

  test("rejects a new, changed, misplaced or missing file", () => {
    const folder = mkdtempSync(join(tmpdir(), "h1d-"));
    try {
      const policy = "create policy p on storage.objects for select using (bucket_id = 'Athlete-Media-Drafts');\r\n";
      for (const path of ["docs", "supabase/migrations"]) {
        mkdirSync(join(folder, path), { recursive: true });
        writeFileSync(join(folder, path, "a.sql"), policy);
      }
      const found = sqlNamingTheBucket(folder);
      assert.equal(found.length, 2);
      assert.equal(policyProblems(found, []).filter((p) => /not on the reviewed list/.test(p)).length, 2);
      const listed = found.map((f) => ({ ...f, deployable: false }));
      assert.deepEqual(policyProblems(found, listed), [
        "supabase/migrations/a.sql: draft-bucket SQL in a deployable folder without approval",
      ]);
      writeFileSync(join(folder, "docs/a.sql"), `${policy}-- edited`);
      assert.match(policyProblems(sqlNamingTheBucket(folder), listed).join("\n"), /changed since/);
      assert.match(policyProblems([], listed).join("\n"), /not found/);
      assert.equal(hashOf("a\r\nb"), hashOf("a\nb"));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("PUB-005: an unchanged hash is not an approval", () => {
  const sha256 = "a".repeat(64);
  const approved = { state: "approved", sha256, by: "A reviewer", evidence: "docs/review.md" };
  const one = (review, more = {}) => reviewProblems([{ file: "db/m1/x.sql", sha256, review, ...more }]);

  test("the repository says of every file whether it was reviewed, and publishing is not approved", () => {
    const entries = [...readReviewed(root), ...readReviewedStorage(root)];
    assert.deepEqual(reviewProblems(entries), []);
    assert.deepEqual(assemblyProblems(root, readAssembledMigration(root)), []);
    assert.deepEqual(unapprovedProblems(root, readBaseline(root)), []);
    for (const name of ["04_publishing", "05_end_unclaimed_invitation", "06_project_state"]) {
      const { review } = entries.find((e) => e.file === `db/m1/${name}.sql`);
      assert.equal(review.state, "pending");
      assert.equal(review.last?.verdict, "REVISE", "no verdict on this or earlier content accepted it");
    }
  });

  test("a record can say what is missing, and an approval in it is itself refused", () => {
    for (const state of ["listed", "pending"]) assert.deepEqual(one({ state }), []);
    for (const review of [undefined, {}, { state: "ok" }]) assert.match(one(review)[0], /does not say/);
    // As complete as a forged one can be.
    assert.match(one(approved)[0], /no record in this repository can give/);
    assert.match(one({ state: "listed" }, { deployable: true })[0], /no record in this repository can give/);
  });

  test("anything new, changed, missing or linked under supabase/ is unapproved, whatever the records say", () => {
    const folder = mkdtempSync(join(tmpdir(), "h1d-"));
    try {
      const write = (path, text) => {
        mkdirSync(join(folder, path, ".."), { recursive: true });
        writeFileSync(join(folder, path), text);
      };
      write("supabase/migrations/1_old.sql", "select 1;\r\n");
      write("supabase/config.toml", "a = 1");
      const baseline = { "supabase/migrations/1_old.sql": hashOf("select 1;\n"), "supabase/config.toml": hashOf("a = 1") };
      const check = (from = baseline) => unapprovedProblems(folder, from);
      assert.deepEqual(check(), []);

      // None of these mention Storage, M1 or a role by name, so nothing else here notices them.
      const added = {
        "supabase/migrations/20270101000000_quiet.sql": "grant update on public.athlete_profiles to public;",
        "supabase/migrations/20270101000001_UPPER.SQL": "select 1;",
        "supabase/migrations/nested/2_deep.sql": "select 1;",
        "supabase/migrations/node_modules/3_hidden.sql": "select 1;",
        "supabase/migrations/constructor": "select 1;",
        "supabase/seed.sql": "select 1;",
        "supabase/functions/publish/index.ts": "export {}",
      };
      for (const [path, text] of Object.entries(added)) write(path, text);
      assert.deepEqual(sqlTouchingStorage(folder), []);
      assert.deepEqual(check().toSorted(), Object.keys(added).map((path) => `${path}: UNAPPROVED, added since the baseline`).toSorted());

      write("supabase/config.toml", "[db.migrations]\nschema_paths = ['../elsewhere.sql']");
      assert.ok(check().includes("supabase/config.toml: UNAPPROVED, changed since the baseline"));
      rmSync(join(folder, "supabase/migrations/1_old.sql"));
      assert.ok(check().includes("supabase/migrations/1_old.sql: in the baseline but not found"));

      // A folder link needs no special right on Windows as a junction.
      mkdirSync(join(folder, "elsewhere"));
      symlinkSync(join(folder, "elsewhere"), join(folder, "supabase/migrations/linked"), "junction");
      assert.ok(check().includes("supabase/migrations/linked: UNAPPROVED, not a plain file"));
      // The CLI's own local notes are not part of the repository.
      write("supabase/.temp/project-ref", "x");
      assert.ok(!check().join().includes(".temp"));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("every SQL file under db/ must be listed, whatever it says", () => {
    const folder = mkdtempSync(join(tmpdir(), "h1d-"));
    try {
      mkdirSync(join(folder, "db/m1"), { recursive: true });
      writeFileSync(join(folder, "db/m1/06_quiet.sql"), "grant update on public.athlete_profiles to public;");
      assert.match(storageProblems(sqlTouchingStorage(folder), [])[0], /06_quiet\.sql: .*not on the reviewed list/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("the M1 migration is unapproved however it is made, and this says if it is also not the tested one", () => {
    const folder = mkdtempSync(join(tmpdir(), "h1d-"));
    try {
      const write = (path, text) => writeFileSync(join(folder, path), text);
      for (const path of ["db/m1", "supabase/migrations"]) mkdirSync(join(folder, path), { recursive: true });
      const parts = ["create table public.pilot_invites ();", "create function commit_publication();\r\n"];
      write("db/m1/01.sql", parts[0]);
      write("db/m1/02.sql", parts[1]);
      const plan = { version: "20261012000002", inputs: ["db/m1/01.sql", "db/m1/02.sql"] };
      const check = (from = plan) => assemblyProblems(folder, from).join("\n");

      assert.equal(check(), "", "not assembled yet, which claims nothing");
      assert.match(check({ ...plan, inputs: plan.inputs.toReversed() }), /not exactly the SQL files/);
      assert.match(check(null), /not exactly the SQL files/);

      const migration = "supabase/migrations/20261012000002_m1.sql";
      write(migration, parts.join("\n"));
      assert.equal(check(), `${migration}: contains M1, which is UNAPPROVED`);

      write(migration, `${parts.join("\n")}\n-- one more line`);
      assert.match(check(), /not exactly the tested/);
      write(migration, parts.join("\n"));
      write("supabase/migrations/20270101000000_other.sql", parts[1]);
      assert.match(check(), /2 migrations contain M1[^]*reserved version/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
