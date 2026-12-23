/**
 * The static check the M1 specification requires: no SQL naming the draft bucket may appear or
 * change without review.
 *
 * Every .sql file that mentions the bucket must be listed, by path and SHA-256, in
 * scripts/hosted-tests/h1-d/reviewed-sql.json. Using the right bucket name approves nothing.
 * Files under supabase/ or db/ are deployable or become so: they must also be marked
 * `deployable`, which only a founder's approval of M1b may justify. None is today.
 *
 * A policy can also reach the bucket without naming it (by a pattern, or by not limiting the
 * bucket at all). So every .sql file under supabase/ or db/ that touches Storage's tables must be
 * on the reviewed list too, under `storageFiles`.
 *
 * Files that change what a policy relies on count too: eligibility, identity and private-schema
 * functions, roles and role membership.
 *
 * NOTHING HERE CAN APPROVE SQL. Whoever changes the SQL can change these records in the same
 * commit, so no record is read as an approval. A matching hash says only that a file is what was
 * listed. `review.state` is `listed` (recorded as it stood) or `pending` (needs a review, or was
 * asked to change); anything else, "approved" included, fails.
 *
 * EVERY NEW MIGRATION FAILS, whatever it contains. supabase-baseline.json holds every file under
 * supabase/ as it was on main on 2026-12-22. Any file added, changed or missing since then fails as
 * unapproved. No other record changes that. The M1 files become one migration later
 * (`assembledMigration`); it fails too, and this also says whether it is exactly the tested files.
 *
 * WHAT RELEASES A MIGRATION is outside this repository and not built here: an independent security
 * review of the exact content, a CI run of that content on the pinned server, and the founders'
 * explicit approval, held somewhere the author cannot write alone (for example a required review
 * by code owners and a protected branch). Only then is the baseline changed.
 *
 * LIMITS. A pull request can also edit the baseline or this file, so a pass is only as good as the
 * review of that pull request. This reads text. SQL assembled at run time, a function reached only through search_path,
 * a change to the eligibility tables' data, or a change made in the dashboard is not seen here;
 * verify.sql reads the database for those.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export const BUCKET_NAME = "athlete-media-drafts";
export const REVIEWED = "scripts/hosted-tests/h1-d/reviewed-sql.json";
export const BASELINE = "scripts/hosted-tests/h1-d/supabase-baseline.json";
const ROOTS = ["supabase", "db", "docs", "scripts", "src"];

export const hashOf = (text) => createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex");

const TOUCHES_STORAGE = /\bstorage\b"?\s*\.\s*"?(objects|buckets)\b|\bschema\s+"?storage\b|search_path[^;\n]*\bstorage\b/i;

/** Every .sql file that mentions the bucket, as repository paths. */
export const sqlNamingTheBucket = (root) =>
  sqlFiles(root, ROOTS, (text) => text.toLowerCase().includes(BUCKET_NAME));

/**
 * What decides a permission without touching Storage's tables: the eligibility and identity
 * functions, anything in the private schema, and roles and who belongs to them.
 */
const TOUCHES_AUTHORIZATION = [
  /\bfunction\b[^;(]*(participation_\w+|owner_eligible|\bprivate\s*\.|\bauth\s*\.|\bstorage\s*\.)/i,
  /\b(create|alter|drop)\s+(role|user)\b/i,
  /\bbypassrls\b/i,
  // Membership: a grant or revoke of a role, which has no ON clause.
  /(^|;)\s*grant\s+(?:(?!\bon\b)[^;])+?\bto\b[^;]*(;|$)/i,
  /(^|;)\s*revoke\s+(?:(?!\bon\b)[^;])+?\bfrom\b[^;]*(;|$)/i,
];

/** Comments replaced by a space, so that one between two words hides nothing. */
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, " ");

/**
 * Every deployable .sql file that could change who reaches Storage, and every file under db/, which
 * becomes a migration. The text is read both as written and without comments: a comment marker
 * inside a string would otherwise hide what follows it.
 */
export const sqlTouchingStorage = (root) => [
  ...sqlFiles(root, ["db"], () => true),
  ...sqlFiles(root, ["supabase"], (text) => [text, withoutComments(text)].some((sql) =>
    TOUCHES_STORAGE.test(sql) || TOUCHES_AUTHORIZATION.some((pattern) => pattern.test(sql)))),
];

/** The Supabase CLI's own notes on this computer. Ignored by git, so they are never deployed from it. */
const LOCAL_STATE = new Set(["supabase/.temp", "supabase/.branches"]);

/**
 * Every difference between supabase/ and the baseline, of any kind of file: config.toml can name SQL
 * elsewhere. A link is refused unread, because what it leads to can change without it.
 */
export function unapprovedProblems(root, baseline) {
  const problems = [];
  const seen = new Set();
  const walk = (folder) => {
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const file = `${folder}/${entry.name}`;
      if (LOCAL_STATE.has(file)) continue;
      if (entry.isDirectory()) walk(file);
      else if (!entry.isFile()) problems.push(`${file}: UNAPPROVED, not a plain file`);
      else {
        seen.add(file);
        // Own names only, so that a file called "constructor" is not found on every object.
        if (!Object.hasOwn(baseline, file)) problems.push(`${file}: UNAPPROVED, added since the baseline`);
        else if (baseline[file] !== hashOf(readFileSync(join(root, file), "utf8"))) problems.push(`${file}: UNAPPROVED, changed since the baseline`);
      }
    }
  };
  if (existsSync(join(root, "supabase"))) walk("supabase");
  for (const file of Object.keys(baseline)) if (!seen.has(file)) problems.push(`${file}: in the baseline but not found`);
  return problems;
}

export function storageProblems(found, reviewed) {
  const listed = new Map(reviewed.map((entry) => [entry.file, entry.sha256]));
  return [
    ...found.filter((f) => !listed.has(f.file)).map((f) => `${f.file}: touches Storage and is not on the reviewed list`),
    ...found.filter((f) => listed.has(f.file) && listed.get(f.file) !== f.sha256)
      .map((f) => `${f.file}: touches Storage and changed since it was reviewed`),
    ...reviewed.filter((entry) => !found.some((f) => f.file === entry.file))
      .map((entry) => `${entry.file}: on the reviewed Storage list but not found`),
  ];
}

/** What each entry says about its review. It can say what is missing, and never that nothing is. */
export function reviewProblems(entries) {
  return entries.flatMap(({ file, deployable, review }) => {
    if (review?.state === "approved" || deployable === true) return [`${file}: claims an approval, which no record in this repository can give`];
    return ["listed", "pending"].includes(review?.state) ? [] : [`${file}: does not say whether it was reviewed`];
  });
}

const M1_OBJECTS = /\b(pilot_invites|account_deletions|athlete_profile_drafts|publishing_switch|published_media|begin_publication|commit_publication|own_deletion_is_open|open_account_deletion|end_unclaimed_invitation|guard_ended_invitation|shut_out_address|shut_out_changed_address|settle_deletion_address|address_settled_at|deletion_addresses|address_is_shut_out|project_state|start_cutover|require_cutover|clear_cutover|require_deletions_allowed|guards_off|require_guards|guard_deletion_address|unexpected_writers|unexpected_callers)\b/i;

/**
 * The one migration the M1 files become. `plan` is `assembledMigration` of the reviewed list. Not
 * existing yet is fine. Existing is never approved here; this adds whether it is at least the only
 * one and exactly the tested files.
 */
export function assemblyProblems(root, plan) {
  const folder = join(root, "db/m1");
  const present = existsSync(folder) ? readdirSync(folder).filter((name) => /\.sql$/i.test(name)).sort().map((name) => `db/m1/${name}`) : [];
  const problems = [];
  if (JSON.stringify(plan?.inputs) !== JSON.stringify(present)) {
    problems.push("assembledMigration: its inputs are not exactly the SQL files in db/m1, in order");
  }
  const built = sqlFiles(root, ["supabase/migrations"], (text, name) => M1_OBJECTS.test(text) || name.startsWith(`${plan?.version}_`));
  if (built.length > 1) problems.push(`assembledMigration: ${built.length} migrations contain M1; there may be one`);
  const expected = hashOf(present.map((file) => readFileSync(join(root, file), "utf8")).join("\n"));
  for (const { file, sha256 } of built) {
    problems.push(`${file}: contains M1, which is UNAPPROVED`);
    if (!file.startsWith(`supabase/migrations/${plan?.version}_`)) problems.push(`${file}: contains M1 but does not have its reserved version`);
    if (sha256 !== expected) problems.push(`${file}: is not exactly the tested db/m1 files, in order`);
  }
  return problems;
}

function sqlFiles(root, folders, wanted) {
  const found = [];
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(path);
      } else if (/\.sql$/i.test(entry.name)) {
        const text = readFileSync(path, "utf8");
        if (wanted(text, entry.name)) {
          found.push({ file: relative(root, path).replaceAll("\\", "/"), sha256: hashOf(text) });
        }
      }
    }
  };
  for (const name of folders) if (existsSync(join(root, name))) walk(join(root, name));
  return found.sort((a, b) => a.file.localeCompare(b.file));
}

export function policyProblems(found, reviewed) {
  const problems = [];
  const listed = new Map(reviewed.map((entry) => [entry.file, entry]));
  for (const { file, sha256 } of found) {
    const entry = listed.get(file);
    if (!entry) problems.push(`${file}: names the draft bucket and is not on the reviewed list`);
    else if (entry.sha256 !== sha256) problems.push(`${file}: changed since it was reviewed`);
    if (/^(supabase|db)\//i.test(file)) problems.push(`${file}: draft-bucket SQL in a deployable folder without approval`);
  }
  for (const { file } of reviewed) {
    if (!found.some((f) => f.file === file)) problems.push(`${file}: on the reviewed list but not found`);
  }
  return problems;
}

const reviewedList = (root) => JSON.parse(readFileSync(join(root, REVIEWED), "utf8"));
export const readReviewed = (root) => reviewedList(root).files;
export const readReviewedStorage = (root) => reviewedList(root).storageFiles;
export const readAssembledMigration = (root) => reviewedList(root).assembledMigration;
export const readBaseline = (root) => JSON.parse(readFileSync(join(root, BASELINE), "utf8")).files;

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const root = resolve(import.meta.dirname, "..");
  const found = sqlNamingTheBucket(root);
  // Prints what is there, for a reviewer. It never writes the list.
  const storage = sqlTouchingStorage(root);
  if (process.argv.includes("--print")) console.log(JSON.stringify({ files: found, storageFiles: storage }, null, 2));
  else {
    const [files, storageFiles] = [readReviewed(root), readReviewedStorage(root)];
    const problems = [
      ...policyProblems(found, files), ...storageProblems(storage, storageFiles),
      ...reviewProblems([...files, ...storageFiles]),
      ...assemblyProblems(root, readAssembledMigration(root)),
      ...unapprovedProblems(root, readBaseline(root)),
    ];
    for (const problem of problems) console.error(problem);
    console.log(problems.length ? "draft Storage policy check FAILED" : `draft Storage policy check passed: supabase/ is unchanged since the baseline, and ${found.length + storageFiles.length} listed files are as recorded.\nThis approves nothing. db/m1 is unapproved: a release needs an independent review, CI evidence and the founders' approval, recorded outside this repository.`);
    if (problems.length) process.exitCode = 1;
  }
}
