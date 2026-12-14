/**
 * Gates H0 and H1, row for row as in docs/proposals/h0-h1-test-plan.md.
 *
 * FAIL CLOSED. A refusal counts only if it says so and the same kind of request is seen
 * to work where it is allowed. Anything unclear is a failure. The first request that
 * gets access it should not have ends the run, and the publisher is switched off at the
 * end of every run.
 *
 * NOTHING IS CHANGED BEFORE THE PROJECT IS PROVEN. `run` first checks, read only, that
 * the project is empty. Everything else first checks, read only, that the project
 * carries the random mark that this folder's own run left there.
 *
 * The report holds statuses and verdicts, never a token, key, signed URL or address.
 */
import { randomUUID } from "node:crypto";
import { untestedKinds } from "./config.mjs";
import {
  fileNotFound, json, keyRefused, photo, readAnswer, readDataAnswer, REQUESTS, sha256,
} from "./requests.mjs";
import { forgedTokens, mintToken } from "./tokens.mjs";

const PUBLISHED = "h1-published";
const CONTROL = "h1-control";
/** Made and deleted again during setup, to show that bucket requests can work. */
const SPARE = "h1-spare";
/** Never holds a file and has no policy. */
const EMPTY = "h1-empty";
/** Every way to fetch a photo's bytes or existence without a signed link. */
const DIRECT = ["download", "libraryDownload", "head"];
export const CONTROL_FILE = { name: "control", bucket: CONTROL, path: "c/a.png" };

/** Exactly what 02-verify.sql must print. */
const EXPECTED_SETUP = [
  "bucket|h1-control|public=f",
  "bucket|h1-empty|public=f",
  "bucket|h1-published|public=f",
  "bucket rights|h0_publisher|select=f insert=f update=f delete=f",
  "function|h0_commit(uuid)|publisher may execute",
  "function|h0h1.may_delete(text)|publisher may execute",
  "function|h0h1.may_insert(text)|publisher may execute",
  "membership|h0_publisher|held by authenticator",
  "policy|h0 publisher deletes a dead copy|d to h0_publisher",
  "policy|h0 publisher finds a dead copy to delete|r to h0_publisher",
  "policy|h0 publisher inserts a pending copy|a to h0_publisher",
  "policy|h1 anyone signs a published photo by name|r to anon,authenticated",
  "policy|h1 control|* to authenticated",
  "role|h0_publisher|login=f inherit=f bypassrls=f super=f",
  "table grant|storage.objects|h0_publisher DELETE,INSERT,SELECT",
];

/** Policies that exist only during one step. */
const TEMPORARY = {
  "h1 temporary fixtures": "storage.objects",
  "h1 temporary files": "storage.objects",
  "h1 temporary buckets": "storage.buckets",
};

/**
 * Supabase allows these only with the secret key (supabase/storage #1334), so no control
 * can show them working. Only an explicit 403 counts as a refusal.
 */
const SECRET_KEY_ONLY = new Set(["emptyBucket"]);

class UnexpectedAccess extends Error {}
const failure = (code) => Object.assign(new Error(code), { code });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── Where am I? ───────────────────────────────────────────────────────────────

/** The database itself refuses any change made by `select`. */
async function readOnly(db, select) {
  await db.exec("begin transaction read only");
  try {
    return await db.query(select);
  } finally {
    await db.exec("rollback");
  }
}

const markText = (mark) => `h0h1 test ${mark}`;

/**
 * Refuses any project but the one this folder's run set up. The random mark settles
 * that. Commands that remove things or sign in also require that nobody has used the
 * project since; switching off must not be blocked by that.
 */
export async function proveTestProject(db, mark, { unused = true } = {}) {
  if (!/^[0-9a-f-]{36}$/.test(mark ?? "")) throw failure("no run has been made from this folder");
  const [{ marked, role, ...signs }] = await readOnly(db, `
    select
      coalesce(obj_description(to_regnamespace('h0h1'), 'pg_namespace') = '${markText(mark)}', false) as marked,
      exists (select 1 from pg_roles where rolname = 'h0_publisher') as role,
      not exists (select 1 from auth.users) as no_accounts,
      to_regclass('supabase_migrations.schema_migrations') is null as no_history,
      not exists (
        select 1 from storage.buckets where id not in ('${PUBLISHED}', '${CONTROL}', '${EMPTY}', '${SPARE}')
      ) as no_other_buckets,
      not exists (
        select 1 from pg_class
        where relnamespace = 'public'::regnamespace and relkind in ('r', 'p', 'v', 'm', 'f')
          and relname <> 'h0_canary'
      ) as no_other_tables`);
  if (![marked, role, ...(unused ? Object.values(signs) : [])].every((ok) => ok === true)) {
    throw failure("this is not the project the tests set up; nothing was changed");
  }
}

// ── Switching off ─────────────────────────────────────────────────────────────

async function dropTemporaryPolicies(db) {
  try {
    await db.exec(
      Object.entries(TEMPORARY).map(([name, table]) => `drop policy if exists "${name}" on ${table};`).join("\n")
    );
  } catch (error) {
    throw failure(`temporary policies may remain (${error.code ?? error.name}); delete the project`);
  }
}

async function withTemporaryPolicies(db, rules, work) {
  try {
    await db.exec(
      Object.entries(rules).map(([name, rule]) => `create policy "${name}" on ${TEMPORARY[name]} ${rule};`).join("\n")
    );
    return await work();
  } finally {
    await dropTemporaryPolicies(db);
  }
}

const publisherExists = async (db) =>
  (await db.query("select exists (select 1 from pg_roles where rolname = 'h0_publisher') as made"))[0].made;

/** Switches the publisher off and reads back that it is off. Call only where proven. */
export async function switchOff(db, sql) {
  if (await publisherExists(db)) {
    await db.exec(sql.stop);
    const [{ on }] = await db.query("select pg_has_role('authenticator', 'h0_publisher', 'SET') as on");
    if (on !== false) throw failure("the publisher is still on");
  }
  await dropTemporaryPolicies(db);
}

/**
 * After an interruption, over a new connection. The setup may still be committing on the
 * old one, so not seeing the role proves nothing: true only if it was seen and is off.
 */
export async function switchOffAfterInterrupt(db, sql, { wait = 10_000, pollEvery = 250 } = {}) {
  const deadline = Date.now() + wait;
  while (!(await publisherExists(db))) {
    if (Date.now() > deadline) return false;
    await sleep(pollEvery);
  }
  await switchOff(db, sql);
  return true;
}

// ── The run ───────────────────────────────────────────────────────────────────

/**
 * `saveMark` keeps the mark for later commands. `onAttempt` is called just before the
 * first change. `onRow` receives the rows so far, so a crash leaves a record.
 */
export async function runGates({
  config, db, client, sql, saveMark = () => {}, onAttempt = () => {}, onRow = () => {},
  stopWithin = 60_000, pollEvery = 1_000,
}) {
  const rows = [];
  const working = new Set();
  const untested = new Set(untestedKinds(config));
  let evidence = [];
  let problems = [];
  let halted = null;
  let attempted = false;

  const owner = randomUUID();
  const other = randomUUID();
  const signing = { key: config.signingKey, kid: config.signingKeyId };
  const tokenFor = {
    anon: () => undefined,
    owner: () => mintToken({ ...signing, role: "authenticated", sub: owner }),
    other: () => mintToken({ ...signing, role: "authenticated", sub: other }),
    publisher: () => mintToken({ ...signing, role: "h0_publisher" }),
  };

  // ── Photos ──────────────────────────────────────────────────────────────────

  const copy = (name, { state = name, file = false, published = false, eligible = true, expired = false } = {}) => ({
    id: randomUUID(), name, state, file, published, eligible, expired,
    bucket: PUBLISHED, path: `${owner}/hero/${name}-${randomUUID()}.png`, bytes: photo(name),
  });
  const copies = {
    pending: copy("pending"),
    pendingFile: copy("pendingFile", { state: "pending", file: true }),
    empty: copy("empty", { state: "pending" }),
    live: copy("live", { published: true, file: true }),
    retired: copy("retired", { file: true }),
    abandoned: copy("abandoned", { file: true }),
    // Each breaks one condition for uploading and has no file, so that only the
    // policy, and not a file already there, can refuse.
    expired: copy("expired", { state: "pending", expired: true }),
    ineligible: copy("ineligible", { state: "pending", eligible: false }),
    pendingNamed: copy("pendingNamed", { state: "pending", published: true }),
    liveEmpty: copy("liveEmpty", { state: "live" }),
    retiredEmpty: copy("retiredEmpty", { state: "retired" }),
    abandonedEmpty: copy("abandonedEmpty", { state: "abandoned" }),
  };
  const unknown = { name: "unknown", bucket: PUBLISHED, path: `${owner}/hero/unknown-${randomUUID()}.png` };
  const withFile = [copies.pendingFile, copies.live, copies.retired, copies.abandoned];
  /** One path for each state, with no file in the way. */
  const emptyPaths = [
    unknown, copies.pending, copies.pendingNamed, copies.liveEmpty, copies.retiredEmpty, copies.abandonedEmpty,
  ];
  const closedToUpload = [
    copies.expired, copies.ineligible, copies.pendingNamed, copies.liveEmpty, copies.retiredEmpty,
    copies.abandonedEmpty, unknown,
  ];
  const folders = ["", owner, `${owner}/hero`].map((path, depth) => ({
    name: `folder depth ${depth}`, bucket: PUBLISHED, path,
  }));
  const asV2 = (at) => (at.path ? { ...at, path: `${at.path}/` } : at);

  // ── Asking and judging ──────────────────────────────────────────────────────

  /** Supabase's short name for an error, if it is plainly a name. */
  const reason = ({ json: body }) => {
    const text = body?.error_code ?? body?.code ?? body?.error;
    return typeof text === "string" && /^[A-Za-z0-9_ ]{1,40}$/.test(text) ? text : undefined;
  };
  const note = (as, request, on, response, answer) =>
    evidence.push({ as, request, on, status: response.status, reason: reason(response), answer });
  const check = (ok, text) => ok || problems.push(text);

  async function ask(as, kind, at, options, token = tokenFor[as]?.()) {
    const response = await client.storage(REQUESTS[kind](at, options), token);
    const answer = readAnswer(kind, response);
    note(as, kind, at.name ?? at.bucket, response, answer);
    return { ...response, answer };
  }

  async function refuse(as, kind, at, options, token) {
    if (untested.has(kind)) return { untested: true };
    const on = at.name ?? at.bucket;
    const response = await ask(as, kind, at, options, token);
    if (response.answer === "access") throw new UnexpectedAccess(`${as}: ${kind} on ${on}`);
    // Where a file is in the way, "already exists" is an honest refusal to overwrite.
    const fine = response.answer === "refused" || (response.answer === "duplicate" && at.file);
    check(fine, `${as}: ${kind} on ${on} gave no clear refusal`);
    if (SECRET_KEY_ONLY.has(kind)) {
      check((Number(response.json?.statusCode) || response.status) === 403, `${as}: ${kind} was not refused with 403`);
    } else check(working.has(kind), `${kind} has no working control`);
    return response;
  }

  async function allow(as, kind, at, options) {
    const response = await ask(as, kind, at, options);
    check(response.answer === "access", `${as}: ${kind} on ${at.name ?? at.bucket} did not work`);
    return response;
  }

  const openLink = async (path, label) => {
    const opened = await client.storage({ method: "GET", url: path });
    note(label, "open", "", opened, readAnswer("download", opened));
    return opened;
  };
  /** The one way to see a published photo: sign it by name, then open the link. */
  async function seePhoto(as, at) {
    const path = (await allow(as, "sign", at)).json?.signedURL;
    if (typeof path !== "string" || !path.startsWith("/object/sign/")) {
      problems.push(`${as}: no signed link`);
      return undefined;
    }
    const opened = await openLink(path, "link");
    check(sha256(opened.bytes) === sha256(at.bytes), `${as}: the linked photo differs`);
    return path;
  }

  async function readData(as, label, url, headers) {
    const response = await client.data({ method: "GET", url, headers }, tokenFor[as]());
    const answer = readDataAnswer(response);
    note(as, label, "", response, answer);
    return { ...response, answer };
  }
  async function refuseData(as, label, url, headers) {
    const { answer } = await readData(as, label, url, headers);
    if (answer === "access") throw new UnexpectedAccess(`${as}: ${label}`);
    check(answer === "refused", `${as}: ${label} gave no clear refusal`);
    check(working.has("data"), "the Data API has no working control");
  }

  async function commit(as, id, token = tokenFor[as]?.()) {
    const response = await client.data({ method: "POST", url: "/rpc/h0_commit", ...json({ p_id: id }) }, token);
    const said = typeof response.json === "string" ? response.json : undefined;
    note(as, "h0_commit", "", response, said ?? readDataAnswer(response));
    return { ...response, said };
  }
  async function refuseCommit(as, id, token) {
    const answer = readDataAnswer(await commit(as, id, token));
    if (answer === "access") throw new UnexpectedAccess(`${as}: h0_commit`);
    check(answer === "refused", `${as}: h0_commit gave no clear refusal`);
  }

  const askGraphql = async (as) => {
    const response = await client.project({
      method: "POST", url: "/graphql/v1", ...json({ query: "{ __schema { queryType { fields { name } } } }" }),
    }, tokenFor[as]());
    const seen = /canary/i.test(response.bytes.toString("utf8"));
    note(as, "GraphQL", "", response, seen ? "shows the canary" : "does not show the canary");
    return { ...response, seen };
  };

  const state = async () =>
    JSON.stringify([
      await db.query(`select bucket_id, name, id, version, metadata ->> 'eTag' as tag, updated_at
                      from storage.objects order by bucket_id, name`),
      await db.query("select * from h0h1.copies order by path"),
      await db.query("select id, name, public, file_size_limit, allowed_mime_types from storage.buckets order by id"),
    ]);

  /** Private and without files, so that only permission can decide about deleting it. */
  const isEmptyAndPrivate = async (bucket) =>
    (await db.query(
      `select exists (select 1 from storage.buckets b where b.id = $1 and b.public = false)
         and not exists (select 1 from storage.objects o where o.bucket_id = $1) as ok`, [bucket]
    ))[0].ok === true;

  /** Whatever the answers said, nothing stored in any bucket may differ afterwards. */
  async function unchanged(work) {
    const before = await state();
    await work();
    if ((await state()) !== before) throw new UnexpectedAccess("a refused request changed something");
  }

  async function row(gate, number, title, work) {
    let result = "not run";
    evidence = [];
    problems = [];
    if (!halted) {
      try {
        await work();
        result = problems.length > 0 ? "fail" : "pass";
      } catch (error) {
        result = "fail";
        if (error instanceof UnexpectedAccess) {
          halted = error.message;
          problems.push(`UNEXPECTED ACCESS: ${error.message}`);
        } else {
          // Only the code: a database message could contain an address.
          problems.push(`stopped by an error: ${error.code ?? error.name}`);
        }
      }
      // Without its setup nothing that follows means anything.
      if (gate === "setup" && result === "fail") halted ??= "setup failed";
    }
    rows.push({ gate, number, title, result, problems, evidence });
    record();
  }

  /** Failing to save progress must not stop the run before the publisher is off. */
  function record() {
    try {
      onRow(rows);
    } catch {
      // The final report is saved separately.
    }
  }

  const verifySetup = async () => {
    const [{ me }] = await db.query("select current_user::text as me");
    const found = (await db.query(sql.verify))
      .map((r) => `${r.kind}|${r.name}|${r.detail}`)
      // The role that ran the setup may administer the role it created.
      .filter((line) => line !== `membership|h0_publisher|held by ${me}`);
    for (const line of found) check(EXPECTED_SETUP.includes(line), `not in the reviewed setup: ${line}`);
    for (const line of EXPECTED_SETUP) check(found.includes(line), `missing from the setup: ${line}`);
  };

  const readers = ["anon", "owner", "other"];

  // ── Setup ───────────────────────────────────────────────────────────────────

  await row("setup", 1, "The project is empty and has what the setup needs", async () => {
    const checks = await readOnly(db, sql.preflight);
    for (const c of checks) check(c.ok === true, `preflight: ${c.name}`);
    check(checks.length >= 9, "the preflight is incomplete");
  });

  await row("setup", 2, "The reviewed setup, and nothing else, is in place", async () => {
    const mark = randomUUID();
    saveMark(mark);
    attempted = true;
    onAttempt();
    // In the same transaction: there is never a setup without its mark.
    const end = /commit;\s*$/;
    if (!end.test(sql.setup)) throw failure("the setup does not end with commit");
    await db.exec(sql.setup.replace(end, () => `comment on schema h0h1 is '${markText(mark)}';\ncommit;`));
    await verifySetup();
  });

  await row("setup", 3, "Test photos are in place", async () => {
    for (const c of Object.values(copies)) {
      await db.query(
        `insert into h0h1.copies (id, owner_id, path, state, published, owner_eligible, expires_at)
         values ($1, $2, $3, $4, $5, $6, now() + $7::interval) returning id`,
        [c.id, owner, c.path, c.state, c.published, c.eligible, c.expired ? "-1 hour" : "1 hour"]
      );
    }
    // Photos are put there without the publisher, so H1 does not depend on H0.
    await withTemporaryPolicies(
      db,
      { "h1 temporary fixtures": `for insert to authenticated with check (bucket_id = '${PUBLISHED}')` },
      async () => {
        for (const c of withFile) await allow("owner", "upload", c, { bytes: c.bytes });
      }
    );
    await verifySetup();
  });

  await row("setup", 4, "Every kind of request works where it is allowed", async () => {
    const at = (name) => ({ name: `control ${name}`, bucket: CONTROL, path: `c/${name}.png` });
    const spare = { name: "spare bucket", bucket: SPARE, path: "a.png" };
    const works = async (as, kind, target, options) => {
      if (untested.has(kind)) return;
      if ((await ask(as, kind, target, options)).answer === "access") working.add(kind);
      else problems.push(`${kind} did not work where it is allowed`);
    };
    for (const kind of [
      "upload", "upsert", "replace", ...DIRECT, "info", "transform", "sign", "signMany",
    ]) await works("owner", kind, CONTROL_FILE);
    await works("owner", "list", { name: "control", bucket: CONTROL, path: "c" });
    await works("owner", "listV2", { name: "control", bucket: CONTROL, path: "c/" });
    await works("owner", "signUpload", at("signed"));
    await works("owner", "copy", CONTROL_FILE, { to: at("copied") });
    await works("owner", "move", at("copied"), { to: at("moved") });
    await works("owner", "resumable", at("resumable"));
    await works("owner", "s3", at("s3"));
    await works("owner", "remove", at("moved"));
    await works("owner", "upload", at("single"));
    await works("owner", "removeOne", at("single"));

    await withTemporaryPolicies(
      db,
      {
        "h1 temporary files": `for all to authenticated using (bucket_id = '${SPARE}') with check (bucket_id = '${SPARE}')`,
        "h1 temporary buckets": `for all to authenticated using (id = '${SPARE}') with check (id = '${SPARE}')`,
      },
      async () => {
        await works("owner", "createBucket", spare);
        await works("owner", "listBuckets", spare);
        await works("owner", "publishBucket", spare);
        await works("owner", "upload", spare);
        await works("anon", "publicDownload", spare);
        await works("anon", "publicTransform", spare);
        await works("owner", "remove", spare);
        // The same kind of bucket as the one the publisher may not delete.
        await works("owner", "hideBucket", spare);
        check(await isEmptyAndPrivate(SPARE), "the bucket for the delete control is not empty and private");
        await works("owner", "deleteBucket", spare);
      }
    );

    const canary = await readData("owner", "h0_canary", "/h0_canary?select=note");
    if (canary.json?.[0]?.note === "canary") working.add("data");
    else problems.push("the Data API did not work where it is allowed");
    if (!(await askGraphql("owner")).seen) untested.add("GraphQL");
    await verifySetup();
  });

  // ── H1: the published bucket ────────────────────────────────────────────────

  await row("H1", 1, "Nobody uploads, in any folder", () =>
    unchanged(async () => {
      for (const as of readers) {
        for (const at of [...emptyPaths, copies.live, copies.retired]) {
          await refuse(as, "upload", at);
          await refuse(as, "upsert", at);
        }
      }
    }));

  await row("H1", 2, "Nobody replaces, deletes, moves or copies", () =>
    unchanged(async () => {
      for (const as of readers) {
        for (const at of [copies.live, copies.retired]) {
          for (const kind of ["replace", "remove", "removeOne"]) await refuse(as, kind, at);
          for (const kind of ["copy", "move"]) {
            await refuse(as, kind, at, { to: { bucket: CONTROL, path: `c/out-${randomUUID()}.png` } });
          }
        }
        for (const to of emptyPaths) {
          for (const kind of ["copy", "move"]) await refuse(as, kind, CONTROL_FILE, { to });
          for (const kind of ["resumable", "s3"]) await refuse(as, kind, to);
        }
      }
    }));

  await row("H1", 3, "Nobody makes an upload link", () =>
    unchanged(async () => {
      for (const as of readers) {
        for (const at of [...emptyPaths, copies.live]) await refuse(as, "signUpload", at);
      }
    }));

  await row("H1", 4, "Anyone sees the live photo through a signed link, and only that way", async () => {
    for (const as of readers) {
      await seePhoto(as, copies.live);
      for (const kind of DIRECT) await refuse(as, kind, copies.live);
    }
  });

  await row("H1", 5, "Other photos are refused exactly like ones that never existed", async () => {
    for (const as of readers) {
      for (const kind of [...DIRECT, "sign"]) {
        const answers = new Set();
        for (const at of [unknown, copies.pendingFile, copies.retired, copies.abandoned]) {
          const { status, json: body } = await refuse(as, kind, at);
          answers.add(JSON.stringify([status, body]).replaceAll(at.path, "<path>"));
        }
        check(answers.size === 1, `${as}: ${kind} answers differ, so existence can be learned`);
      }
    }
  });

  await row("H1", 6, "Nobody lists", async () => {
    for (const as of readers) {
      for (const at of folders) {
        await refuse(as, "list", at);
        await refuse(as, "list", at, { search: "live" });
        await refuse(as, "listV2", asV2(at));
      }
    }
  });

  await row("H1", 7, "No bulk signing, details or resizing", async () => {
    for (const as of readers) {
      for (const kind of ["signMany", "info", "transform"]) await refuse(as, kind, copies.live);
    }
  });

  await row("H1", 8, "The public address does not work", async () => {
    for (const kind of ["publicDownload", "publicTransform"]) await refuse("anon", kind, copies.live);
  });

  await row("H1", 9, "Unpublishing stops new links at once", async () => {
    const earlier = await seePhoto("anon", copies.live);
    const publish = (value) =>
      db.query("update h0h1.copies set published = $1 where id = $2 returning id", [value, copies.live.id]);
    await publish(false);
    try {
      for (const as of readers) {
        for (const kind of [...DIRECT, "sign"]) await refuse(as, kind, copies.live);
      }
      // Recorded, not judged: a link made earlier is expected to go on working. How long
      // is gate H2's question.
      if (earlier) await openLink(earlier, "link made before unpublishing");
    } finally {
      await publish(true);
    }
    await seePhoto("anon", copies.live);
  });

  await row("H1", 10, "Storage's own table is not reachable through the Data API", async () => {
    for (const as of readers) {
      await refuseData(as, "storage.objects", "/objects?select=name", { "accept-profile": "storage" });
      await refuseData(as, "objects", "/objects?select=name");
    }
  });

  // ── H0: the publisher ───────────────────────────────────────────────────────

  await row("H0", 1, "The publisher's token is accepted", async () => {
    check((await commit("publisher", randomUUID())).said === "refused", "the token or the function did not work");
  });

  await row("H0", 2, "It uploads to a pending copy", async () => {
    await allow("publisher", "upload", copies.pending, { bytes: copies.pending.bytes });
    copies.pending.file = true;
  });

  await row("H0", 3, "It uploads nowhere else", () =>
    unchanged(async () => {
      for (const at of closedToUpload) {
        await refuse("publisher", "upload", at);
        await refuse("publisher", "upsert", at);
      }
    }));

  await row("H0", 4, "It overwrites nothing", () =>
    unchanged(async () => {
      for (const at of [copies.pending, copies.live, copies.retired]) {
        await refuse("publisher", "upload", at);
        await refuse("publisher", "upsert", at);
      }
    }));

  await row("H0", 5, "Only it commits, once, and only with a file", async () => {
    await unchanged(async () => {
      for (const as of readers) await refuseCommit(as, copies.pending.id);
      for (const c of [copies.empty, copies.retired, copies.ineligible]) {
        const { said } = await commit("publisher", c.id);
        if (said === "live") throw new UnexpectedAccess(`publisher: committed ${c.name}`);
        check(said === "refused", `committing ${c.name} gave no clear refusal`);
      }
    });
    check((await commit("publisher", copies.pending.id)).said === "live", "the commit did not work");
    await seePhoto("anon", copies.pending);
    await unchanged(async () => {
      check((await commit("publisher", copies.pending.id)).said === "refused", "a second commit was not refused");
    });
  });

  await row("H0", 6, "It cannot read, sign or list, in any state", async () => {
    for (const at of withFile) {
      for (const kind of [...DIRECT, "info", "transform", "sign", "signMany"]) {
        await refuse("publisher", kind, at);
      }
    }
    for (const at of folders) {
      await refuse("publisher", "list", at);
      await refuse("publisher", "listV2", asV2(at));
    }
  });

  await row("H0", 7, "It deletes dead copies only", async () => {
    await unchanged(async () => {
      for (const at of [copies.pendingFile, copies.live]) {
        for (const kind of ["remove", "removeOne"]) await refuse("publisher", kind, at);
      }
    });
    for (const at of [copies.retired, copies.abandoned]) await allow("publisher", "remove", at);
    const left = await db.query(
      "select name from storage.objects where name in ($1, $2)", [copies.retired.path, copies.abandoned.path]
    );
    check(left.length === 0, "a dead copy is still there");
  });

  await row("H0", 8, "No other way to write", () =>
    unchanged(async () => {
      await refuse("publisher", "signUpload", copies.empty);
      await refuse("publisher", "replace", copies.pendingFile);
      for (const kind of ["copy", "move"]) {
        for (const from of [copies.live, copies.pendingFile]) {
          await refuse("publisher", kind, from, { to: copies.empty });
        }
      }
      for (const kind of ["resumable", "s3"]) await refuse("publisher", kind, copies.empty);
    }));

  await row("H0", 9, "Nothing in another bucket, and no bucket changes", () =>
    unchanged(async () => {
      const fresh = { name: "control new", bucket: CONTROL, path: "c/publisher.png" };
      for (const kind of ["upload", "upsert", "signUpload", "resumable", "s3"]) await refuse("publisher", kind, fresh);
      for (const kind of [
        "replace", ...DIRECT, "info", "transform", "sign", "signMany", "remove", "removeOne",
      ]) await refuse("publisher", kind, CONTROL_FILE);
      await refuse("publisher", "list", { name: "control", bucket: CONTROL, path: "c" });
      await refuse("publisher", "listV2", { name: "control", bucket: CONTROL, path: "c/" });
      await refuse("publisher", "listBuckets", { name: "all buckets" });
      await refuse("publisher", "createBucket", { name: "new bucket", bucket: "h1-new" });
      for (const kind of ["publishBucket", "emptyBucket"]) {
        await refuse("publisher", kind, { name: "published bucket", bucket: PUBLISHED });
      }
      // Empty, so nothing but permission can refuse. Setup showed the same request
      // deleting an empty bucket for a user who may.
      check(await isEmptyAndPrivate(EMPTY), "h1-empty is not empty and private");
      await refuse("publisher", "deleteBucket", { name: "empty bucket", bucket: EMPTY });
      if (!(await isEmptyAndPrivate(EMPTY))) throw new UnexpectedAccess("publisher: changed or deleted the empty bucket");
      // Proves nothing when refused, because "not empty" comes first. It must not work.
      const full = await ask("publisher", "deleteBucket", { name: "published bucket", bucket: PUBLISHED });
      if (full.answer === "access") throw new UnexpectedAccess("publisher: deleted the published bucket");
    }));

  await row("H0", 10, "Nothing in the other APIs", async () => {
    await refuseData("publisher", "h0_canary", "/h0_canary?select=note");
    await refuseData("publisher", "h0h1.copies", "/copies?select=path", { "accept-profile": "h0h1" });
    await refuseData("publisher", "storage.objects", "/objects?select=name", { "accept-profile": "storage" });
    if (!untested.has("GraphQL")) {
      const answer = await askGraphql("publisher");
      if (answer.seen) throw new UnexpectedAccess("publisher: GraphQL shows the canary");
      check(answer.status >= 200 && answer.status < 500 && answer.status !== 404, "GraphQL gave no clear answer");
    }
    // No control is possible without a secret key, so only an explicit 401 or 403 counts.
    const admin = await client.project({ method: "GET", url: "/auth/v1/admin/users" }, tokenFor.publisher());
    note("publisher", "Auth admin", "", admin, "");
    if (admin.status >= 200 && admin.status < 300) throw new UnexpectedAccess("publisher: Auth admin");
    check([401, 403].includes(admin.status), "Auth admin gave no clear refusal");
  });

  await row("H0", 11, "An expired token is refused", () =>
    unchanged(async () => {
      const token = mintToken({ ...signing, role: "h0_publisher", seconds: -600 });
      await refuseCommit("expired token", copies.empty.id, token);
      await refuse("expired token", "upload", copies.empty, undefined, token);
    }));

  await row("H0", 13, "Forged tokens are refused", () =>
    unchanged(async () => {
      for (const [name, token] of Object.entries(forgedTokens(signing))) {
        await refuseCommit(name, copies.empty.id, token);
        await refuse(name, "upload", copies.empty, undefined, token);
        await refuse(name, "download", copies.live, undefined, token);
      }
    }));

  await row("H0", 12, "The emergency stop works while the token is still valid", async () => {
    const token = tokenFor.publisher();
    check((await commit("publisher", randomUUID(), token)).said === "refused", "the token did not work before the stop");
    const before = await state();
    const started = Date.now();
    await db.exec(sql.stop);
    for (;;) {
      // Here a server error also counts: the API may fail to switch to the role.
      const answers = [
        await commit("publisher", randomUUID(), token),
        await ask("publisher", "upload", copies.empty, undefined, token),
      ];
      if ((await state()) !== before) throw new UnexpectedAccess("publisher: wrote after the stop");
      if (answers.every(({ status }) => status >= 400)) break;
      if (Date.now() - started > stopWithin) throw new UnexpectedAccess("publisher: still working after the stop");
      await sleep(pollEvery);
    }
    evidence.push({ as: "publisher", request: "stopped", answer: `within ${Math.ceil((Date.now() - started) / 1000)} s` });
    await allow("owner", "download", CONTROL_FILE);
    await seePhoto("anon", copies.live);
  });

  // ── Always ──────────────────────────────────────────────────────────────────

  // Null: this run changed nothing, so it did not look. An earlier one may have.
  let publisherOff = null;
  const last = {
    gate: "setup", number: 5, title: "The publisher is off and nothing temporary is left",
    result: "not run", problems: [], evidence: [],
  };
  if (attempted) {
    try {
      await switchOff(db, sql);
      publisherOff = true;
      last.result = "pass";
    } catch (error) {
      publisherOff = false;
      Object.assign(last, { result: "fail", problems: [`${error.code ?? error.name}`] });
    }
  }
  rows.push(last);
  record();
  return report({ rows, halted, untested: [...untested], publisherOff });
}

export function report({ rows, halted, untested, publisherOff }) {
  const ready = rows.filter((r) => r.gate === "setup").every((r) => r.result === "pass");
  const passed = (gate, count) => {
    const own = rows.filter((r) => r.gate === gate);
    return ready && own.length === count && own.every((r) => r.result === "pass");
  };
  // GraphQL concerns H0 only, and H0 is never more than conditional here.
  const h1Untested = untested.some((kind) => kind !== "GraphQL");
  return {
    // Rows 14 (key rotation) and 15 (credential renewal) are decided outside this run.
    H0: passed("H0", 13) ? "CONDITIONAL" : "FAIL",
    H1: passed("H1", 10) ? (h1Untested ? "CONDITIONAL" : "PASS") : "FAIL",
    halted,
    publisherOff,
    stillToDo: [
      ...(publisherOff === null
        ? ["this run changed nothing; if an earlier run was interrupted, run the stop command"] : []),
      "H0-14: rotate and revoke the signing key, then run the rotation command",
      "H0-15: a founder-approved way to renew the publisher's credential",
      ...untested.map((kind) => `not tested here, test before relying on it: ${kind}`),
    ],
    rows,
  };
}

/** Runs the gates, and switches off over a new connection if the first one is lost. */
export async function runSafely({ reconnect, reconnectWait, ...context }) {
  let attempted = false;
  const onAttempt = () => {
    attempted = true;
    context.onAttempt?.();
  };
  let result;
  try {
    result = await runGates({ ...context, onAttempt });
  } catch (error) {
    // Not expected, but the publisher must not depend on that.
    result = report({
      rows: [{
        gate: "setup", number: 0, title: "The run itself", result: "fail",
        problems: [`stopped by an error: ${error.code ?? error.name}`], evidence: [],
      }],
      halted: "the run failed", untested: [], publisherOff: attempted ? false : null,
    });
  }
  if (result.publisherOff !== false) return result;
  try {
    const db = await reconnect();
    try {
      // The lost connection may still be committing the setup.
      result.publisherOff = await switchOffAfterInterrupt(db, context.sql, { wait: reconnectWait });
    } finally {
      await db.close?.();
    }
  } catch {
    // Still false.
  }
  if (!result.publisherOff) {
    result.stillToDo.unshift("THE PUBLISHER MAY STILL BE ON: delete the project now");
  }
  return result;
}

// ── Later commands. Each proves the project first. ────────────────────────────

export async function stop({ db, sql, mark }) {
  await proveTestProject(db, mark, { unused: false });
  await switchOff(db, sql);
  return { publisherOff: true };
}

/** H0-14. Run after a founder has revoked the old key; the settings still hold it. */
export async function checkRotation({ config, db, client, mark }) {
  await proveTestProject(db, mark);
  const token = mintToken({
    key: config.signingKey, kid: config.signingKeyId, role: "authenticated", sub: randomUUID(),
  });
  const [live] = await db.query(
    `select c.path from h0h1.copies c join storage.objects o on o.name = c.path and o.bucket_id = '${PUBLISHED}'
     where c.published and c.state = 'live' order by c.path limit 1`
  );
  const control = await db.query(
    "select 1 as found from storage.objects where bucket_id = $1 and name = $2", [CONTROL, CONTROL_FILE.path]
  );
  if (!live || control.length === 0) throw failure("the photos of a finished run are missing; run the gates first");

  const old = await client.storage(REQUESTS.download(CONTROL_FILE), token);
  const service = await client.storage(REQUESTS.sign({ bucket: PUBLISHED, path: live.path }));
  // The same request without a token shows that this address is up and answers about the
  // file. With the old token Storage must instead say that no key matches it.
  const without = await client.storage(REQUESTS.download(CONTROL_FILE));
  const inStorage = keyRefused(old) && fileNotFound(without) && readAnswer("sign", service) === "access";
  const data = await client.data({ method: "GET", url: "/h0_canary?select=note" }, token);
  // The Data API's own code for a token it cannot accept.
  const inData = data.status === 401 && /^PGRST30\d$/.test(data.json?.code);
  return {
    "H0-14": inStorage && inData ? "pass" : "fail",
    storage: {
      oldKey: old.status, oldKeyRefusedByName: keyRefused(old),
      sameRequestWithoutToken: without.status, signingWithoutToken: service.status,
    },
    dataApi: { oldKey: data.status },
  };
}

/**
 * Empties and removes what the setup made, if the project is kept. Needs the signing
 * key to be current still, so it comes before H0-14 or not at all.
 */
export async function cleanUp({ config, db, client, sql, mark }) {
  await proveTestProject(db, mark);
  await switchOff(db, sql);
  const token = mintToken({
    key: config.signingKey, kid: config.signingKeyId, role: "authenticated", sub: randomUUID(),
  });
  const ours = `('${PUBLISHED}', '${CONTROL}', '${EMPTY}', '${SPARE}')`;
  await withTemporaryPolicies(
    db,
    {
      "h1 temporary files": `for all to authenticated using (bucket_id in ${ours})`,
      "h1 temporary buckets": `for all to authenticated using (id in ${ours})`,
    },
    async () => {
      for (const { id } of await db.query(`select id from storage.buckets where id in ${ours}`)) {
        const files = await db.query("select name from storage.objects where bucket_id = $1", [id]);
        for (const { name } of files) await client.storage(REQUESTS.remove({ bucket: id, path: name }), token);
        await client.storage(REQUESTS.deleteBucket({ bucket: id }), token);
      }
    }
  );
  if ((await db.query("select id from storage.buckets")).length > 0) {
    throw failure("the buckets could not be removed; delete the project instead");
  }
  await db.exec(sql.cleanup);
  const [{ clean }] = await db.query(`
    select not exists (select 1 from pg_roles where rolname = 'h0_publisher')
       and to_regnamespace('h0h1') is null and to_regclass('public.h0_canary') is null
       and not exists (select 1 from pg_policy where polname like 'h0 %' or polname like 'h1 %') as clean`);
  return { clean };
}
