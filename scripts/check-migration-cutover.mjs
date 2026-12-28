/**
 * Every migration after M1 must first make sure that no account deletion is open, and that none can
 * open while it runs: db/m1/06_project_state.sql, private.require_cutover. PostgreSQL cannot make a
 * migration ask, because whoever applies one owns the database. This looks at the files instead.
 *
 * FAILS CLOSED. It does not guess which migrations touch what M1 protects: every one that is not in
 * the short list below needs the check, and one it cannot read completely fails. If a migration
 * really has nothing to do with M1, the founders change this file, in a reviewed pull request.
 *
 * The only accepted form, so that the check and the changes share one transaction:
 *
 *   begin;
 *   select private.require_cutover('m1b');
 *   ...
 *   commit;
 *
 * PASSING APPROVES NOTHING. Whoever writes a migration can change this file in the same commit, so a
 * pass is only as good as the review of that pull request. scripts/check-draft-storage-policies.mjs
 * refuses every new migration anyway, until its baseline is changed. A real release needs a review the
 * author cannot give, held outside this repository.
 *
 * LIMITS. It reads files. SQL run by hand, in the dashboard or put together at run time is not seen,
 * and neither is what a function called by a migration does.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hashOf } from "./check-draft-storage-policies.mjs";

const FOLDER = "supabase/migrations";
/** The version reserved for M1; see db/m1/README.md. */
export const M1_VERSION = "20261012000002";

/** What production has. M1 installs only on top of exactly these. */
const BEFORE_M1 = new Set([
  "20260825000001_create_athlete_profiles.sql",
  "20260825000002_create_athlete_media_storage.sql",
  "20260911000001_restrict_anon_profile_columns.sql",
  "20260928000001_add_published_profile_rpc.sql",
  "20260928000002_scope_media_reads_to_referenced_hero.sql",
  "20260928000003_restrict_profile_table_reads.sql",
  "20260929000001_harden_set_updated_at_search_path.sql",
  "20261008000001_create_athlete_participation.sql",
  "20261008000002_create_participation_events.sql",
  "20261008000003_create_participation_functions.sql",
  "20261012000001_phase1b_participation_enforcement.sql",
]);

/** Written before M1 and never applied to production. Once M1 is here they need the check like any other. */
const GUARDIAN = new Set([
  "20261013000001_guardian_bearer_peek_redeem.sql",
  "20261014000001_guardian_rate_limit_infrastructure.sql",
  "20261014000002_peek_guardian_request_volatile.sql",
  "20261014000003_arm_guardian_rate_limit_pre_request.sql",
]);

/**
 * What keeps the two apart. A migration that names any of it, also inside a string, could switch it
 * off after asking. Replacing one of these needs a change here, and so a review.
 */
const MACHINERY = /\b(project_state|start_cutover|clear_cutover|lock_project_state|guards_off|require_(guards|no_open_deletion|deletions_allowed|read_committed)|guard_(project_state|account_deletion|deletion_address|ended_invitation|pilot_invite)\w*|shut_out_\w+|session_replication_role|standard_conforming_strings)\b|\bathlesite\.|\b(disable|replica)\s+(trigger|rule)\b|\bdrop\s+(schema|owned|extension)\b/i;

const TRANSACTION = /^(begin|start|commit|end|rollback|abort|prepare\s+transaction|savepoint|release)\b/i;

/**
 * Splits SQL into statements, without comments and with single spaces. Throws on anything that does
 * not end, so that nothing is hidden behind a string this reads differently from PostgreSQL.
 */
export function statementsOf(sql) {
  const found = [];
  let now = "";
  let at = 0;
  const until = (end, from) => {
    const stop = sql.indexOf(end, from);
    if (stop < 0) throw new Error(`${end} is missing`);
    return stop + end.length;
  };
  while (at < sql.length) {
    const rest = sql.slice(at, at + 80);
    let next;
    if (rest.startsWith("--")) {
      const line = sql.slice(at).search(/[\r\n]/);
      next = line < 0 ? sql.length : at + line;
      now += " ";
    } else if (rest.startsWith("/*")) {
      // PostgreSQL's comments nest.
      let depth = 1;
      next = at + 2;
      while (depth > 0) {
        const open = sql.indexOf("/*", next);
        const close = until("*/", next);
        if (open >= 0 && open < close - 2) [depth, next] = [depth + 1, open + 2];
        else [depth, next] = [depth - 1, close];
      }
      now += " ";
    } else if (rest[0] === "'" || rest[0] === '"') {
      const quote = rest[0];
      const escapes = quote === "'" && /(^|[^\w$])e$/i.test(now);
      if (/(^|[^\w$])u&$/i.test(now)) throw new Error("U& strings and names are not read");
      next = at + 1;
      for (;;) {
        if (next >= sql.length) throw new Error(`${quote} is missing`);
        if (escapes && sql[next] === "\\") next += 2;
        else if (sql[next] !== quote) next += 1;
        else if (sql[next + 1] === quote) next += 2;
        else break;
      }
      next += 1;
      now += sql.slice(at, next);
    } else if (rest[0] === "$" && !/[\w$]$/.test(now) && /^\$([A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/.test(sql.slice(at))) {
      const [tag] = /^\$([A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/.exec(sql.slice(at));
      next = until(tag, at + tag.length);
      now += sql.slice(at, next);
    } else if (rest[0] === ";") {
      found.push(now);
      now = "";
      next = at + 1;
    } else if (rest[0] === "\\") {
      throw new Error("a backslash outside a string: psql commands are not SQL");
    } else {
      now += /\s/.test(rest[0]) ? " " : rest[0];
      next = at + 1;
    }
    at = next;
  }
  if (now.trim()) throw new Error("the last statement does not end with ;");
  return found.map((text) => text.trim().replace(/ +/g, " ")).filter(Boolean);
}

/** Why this migration does not have the check in the accepted form. Empty is right. */
export function prerequisiteProblems(sql) {
  let statements;
  try {
    statements = statementsOf(sql);
  } catch (error) {
    return [`cannot be read completely: ${error.message}`];
  }
  const problems = [];
  if (!/^begin$/i.test(statements[0] ?? "")) problems.push("the first statement must be: begin;");
  if (!/^select private\.require_cutover\('[a-z0-9][a-z0-9._-]{1,62}'\)$/i.test(statements[1] ?? "")) {
    problems.push("the second statement must be: select private.require_cutover('<label>');");
  }
  if (!/^commit$/i.test(statements.at(-1) ?? "")) problems.push("the last statement must be: commit;");
  if (statements.slice(1, -1).some((text) => TRANSACTION.test(text))) problems.push("it ends or divides its transaction before the end");
  // Comments are gone here, but not what is inside strings and function bodies.
  const body = statements.slice(2).join(";\n");
  const named = MACHINERY.exec(body.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, " ").replace(/\s+/g, " ")) ?? MACHINERY.exec(body);
  if (named) problems.push(`it names what keeps deletions and cutovers apart: ${named[0]}`);
  if (/require_cutover/i.test(body)) problems.push("require_cutover is named again after the check");
  return problems;
}

/** Every problem of the migrations under `root`. */
export function cutoverProblems(root) {
  if (!existsSync(join(root, FOLDER))) return [];
  const problems = [];
  const entries = readdirSync(join(root, FOLDER), { withFileTypes: true }).toSorted((a, b) => (a.name < b.name ? -1 : 1));
  const read = (name) => readFileSync(join(root, FOLDER, name), "utf8");
  const plain = [];
  for (const entry of entries) {
    if (entry.isFile() && /^\d{14}_\w+\.sql$/.test(entry.name)) plain.push(entry.name);
    else problems.push(`${FOLDER}/${entry.name}: not a plain migration file with a 14-digit version`);
  }
  const m1 = plain.filter((name) => name.startsWith(`${M1_VERSION}_`));
  // Its version alone says nothing: it must be the files that were tested.
  const parts = existsSync(join(root, "db/m1")) ? readdirSync(join(root, "db/m1")).filter((name) => /\.sql$/i.test(name)).sort() : [];
  const tested = hashOf(parts.map((name) => readFileSync(join(root, "db/m1", name), "utf8")).join("\n"));
  for (const name of m1) {
    if (parts.length === 0 || m1.length > 1 || hashOf(read(name)) !== tested) problems.push(`${FOLDER}/${name}: has the version of M1 and is not exactly the db/m1 files`);
  }
  for (const name of plain) {
    if (BEFORE_M1.has(name) || m1.includes(name) || (GUARDIAN.has(name) && m1.length === 0)) continue;
    if (name.slice(0, 14) < M1_VERSION) problems.push(`${FOLDER}/${name}: a new migration with a version before M1`);
    if (m1.length === 0) problems.push(`${FOLDER}/${name}: comes before M1, which must be the next one`);
    for (const problem of prerequisiteProblems(read(name))) problems.push(`${FOLDER}/${name}: ${problem}`);
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const root = resolve(process.argv[2] ?? join(import.meta.dirname, ".."));
  const problems = cutoverProblems(root);
  for (const problem of problems) console.error(problem);
  console.log(problems.length
    ? "migration cutover check FAILED"
    : "migration cutover check passed: no migration is without the cutover check where it needs one.\nThis approves nothing. The guardian migrations need the check, too, once M1 is there.");
  if (problems.length) process.exitCode = 1;
}
