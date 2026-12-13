/**
 * Gates H0 and H1, row for row as in docs/proposals/h0-h1-test-plan.md.
 *
 * FAIL CLOSED. A refusal counts only if the same kind of request is seen to work where
 * it is allowed. Anything unclear is a failure. The first request that gets access it
 * should not have ends the run, and the publisher is always switched off at the end.
 *
 * The report holds statuses and verdicts, never a token, key, signed URL or address.
 */
import { randomUUID } from "node:crypto";
import { photo, readAnswer, REQUESTS, sha256 } from "./requests.mjs";
import { forgedTokens, mintToken } from "./tokens.mjs";

const PUBLISHED = "h1-published";
const CONTROL = "h1-control";
export const CONTROL_FILE = { bucket: CONTROL, path: "c/a.png" };

/** Exactly what 02-verify.sql must print. */
const EXPECTED_SETUP = [
  "bucket|h1-control|public=f",
  "bucket|h1-published|public=f",
  "function|h0_commit(uuid)|publisher may execute",
  "function|h0h1.may_delete(text)|publisher may execute",
  "function|h0h1.may_insert(text)|publisher may execute",
  "membership|h0_publisher|held by authenticator",
  "policy|h0 publisher deletes a dead copy|d to h0_publisher",
  "policy|h0 publisher finds a dead copy to delete|r to h0_publisher",
  "policy|h0 publisher inserts a pending copy|a to h0_publisher",
  "policy|h1 anyone reads a published photo by name|r to anon,authenticated",
  "policy|h1 control|* to authenticated",
  "role|h0_publisher|login=f inherit=f bypassrls=f super=f",
  "table grant|storage.objects|h0_publisher DELETE,INSERT,SELECT",
];

class UnexpectedAccess extends Error {}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jsonBody = (value) => ({
  headers: { "content-type": "application/json" }, body: JSON.stringify(value),
});

export async function runGates({ config, db, client, sql, stopWithin = 60_000, pollEvery = 1_000 }) {
  const rows = [];
  const controls = {};
  let evidence = [];
  let problems = [];
  let halted = null;

  const owner = randomUUID();
  const other = randomUUID();
  const signing = { key: config.signingKey, kid: config.signingKeyId };
  const tokenFor = {
    anon: () => undefined,
    owner: () => mintToken({ ...signing, role: "authenticated", sub: owner }),
    other: () => mintToken({ ...signing, role: "authenticated", sub: other }),
    publisher: () => mintToken({ ...signing, role: "h0_publisher" }),
  };
  const isOff = (kind) => config.featuresOff.includes(kind);

  // ── Photos ──────────────────────────────────────────────────────────────────

  const copy = (name, { state = name, file = true, published = false, eligible = true, expired = false } = {}) => ({
    id: randomUUID(), name, state, file, published, eligible, expired,
    bucket: PUBLISHED, path: `${owner}/hero/${name}-${randomUUID()}.png`, bytes: photo(name),
  });
  const copies = {
    pending: copy("pending", { file: false }),
    pendingFile: copy("pendingFile", { state: "pending" }),
    empty: copy("empty", { state: "pending", file: false }),
    expired: copy("expired", { state: "pending", file: false, expired: true }),
    ineligible: copy("ineligible", { state: "pending", file: false, eligible: false }),
    live: copy("live", { published: true }),
    retired: copy("retired"),
    abandoned: copy("abandoned"),
  };
  const unknown = { name: "unknown", bucket: PUBLISHED, path: `${owner}/hero/unknown-${randomUUID()}.png` };
  const withFile = [copies.pendingFile, copies.live, copies.retired, copies.abandoned];
  const folders = ["", owner, `${owner}/hero`].map((path, depth) => ({
    name: `folder depth ${depth}`, bucket: PUBLISHED, path,
  }));

  // ── Asking and judging ──────────────────────────────────────────────────────

  const note = (as, request, on, status, answer) => evidence.push({ as, request, on, status, answer });

  async function ask(as, kind, at, options, token = tokenFor[as]?.()) {
    const response = await client.storage(REQUESTS[kind](at, options), token);
    const answer = readAnswer(kind, response);
    note(as, kind, at.name ?? at.bucket, response.status, answer);
    return { ...response, answer };
  }

  async function refuse(as, kind, at, options, token) {
    const response = await ask(as, kind, at, options, token);
    if (response.answer === "access") throw new UnexpectedAccess(`${as}: ${kind} on ${at.name ?? at.bucket}`);
    if (response.answer === "unclear") problems.push(`${as}: ${kind} on ${at.name ?? at.bucket} is unclear`);
    if (controls[kind] !== "works" && controls[kind] !== "off") problems.push(`${kind} has no working control`);
    return response;
  }

  async function allow(as, kind, at, options) {
    const response = await ask(as, kind, at, options);
    if (response.answer !== "access") problems.push(`${as}: ${kind} on ${at.name ?? at.bucket} did not work`);
    return response;
  }

  /** A request outside Storage's file operations. `leaked` decides if a 2xx is access. */
  async function refuseOther(as, label, send, { token = tokenFor[as]?.(), leaked = () => true } = {}) {
    const response = await send(token);
    const answer = readAnswer("other", response);
    const access = answer === "access" && leaked(response);
    note(as, label, "", response.status, access ? "access" : answer === "access" ? "refused" : answer);
    if (access) throw new UnexpectedAccess(`${as}: ${label}`);
    if (answer === "unclear") problems.push(`${as}: ${label} is unclear`);
  }

  async function commit(as, id, token = tokenFor[as]?.()) {
    const response = await client.data({ method: "POST", url: "/rpc/h0_commit", ...jsonBody({ p_id: id }) }, token);
    note(as, "h0_commit", "", response.status, typeof response.json === "string" ? response.json : "refused");
    return response;
  }
  async function refuseCommit(as, id, token) {
    const response = await commit(as, id, token);
    if (response.status >= 200 && response.status < 300) throw new UnexpectedAccess(`${as}: h0_commit`);
    if (readAnswer("other", response) !== "refused") problems.push(`${as}: h0_commit is unclear`);
  }

  const check = (ok, text) => ok || problems.push(text);

  const state = async () =>
    JSON.stringify([
      await db.query(`select name, id, version, metadata ->> 'eTag' as tag, updated_at
                      from storage.objects where bucket_id = '${PUBLISHED}' order by name`),
      await db.query("select * from h0h1.copies order by path"),
      await db.query("select id, public, file_size_limit, allowed_mime_types from storage.buckets order by id"),
    ]);

  /** Whatever the answers said, nothing stored may differ afterwards. */
  async function unchanged(work) {
    const before = await state();
    await work();
    if ((await state()) !== before) throw new UnexpectedAccess("a refused request changed something");
  }

  async function row(gate, number, title, work) {
    if (halted) {
      rows.push({ gate, number, title, result: "not run", problems: [], evidence: [] });
      return;
    }
    evidence = [];
    problems = [];
    let result;
    try {
      await work();
      result = problems.length > 0 ? "fail" : "pass";
    } catch (error) {
      result = "fail";
      if (error instanceof UnexpectedAccess) {
        halted = error.message;
        problems.push(`UNEXPECTED ACCESS: ${error.message}`);
      } else {
        // Only the code: a message could contain an address.
        problems.push(`stopped by an error: ${error.code ?? error.name}`);
      }
      // Without its setup nothing that follows means anything.
      if (gate === "setup") halted ??= "setup failed";
    }
    rows.push({ gate, number, title, result, problems, evidence });
  }

  const verifySetup = async () => {
    const [{ me }] = await db.query("select current_user::text as me");
    const found = (await db.query(sql.verify))
      .map((r) => `${r.kind}|${r.name}|${r.detail}`)
      // The role that ran the setup may administer the role it created.
      .filter((line) => line !== `membership|h0_publisher|held by ${me}`);
    check(
      JSON.stringify(found.sort()) === JSON.stringify([...EXPECTED_SETUP].sort()),
      "02-verify.sql does not show exactly the reviewed setup"
    );
  };

  const readers = ["anon", "owner", "other"];
  let installed = false;

  try {
    // ── Setup ─────────────────────────────────────────────────────────────────

    await row("setup", 1, "The project is empty and has what the setup needs", async () => {
      const checks = await db.query(sql.preflight);
      if (checks.length === 0 || checks.some((c) => c.ok !== true)) {
        for (const c of checks) check(c.ok === true, `preflight: ${c.name}`);
        throw Object.assign(new Error(), { code: "preflight" });
      }
    });

    await row("setup", 2, "The reviewed setup, and nothing else, is in place", async () => {
      await db.exec(sql.setup);
      installed = true;
      await verifySetup();
      if (problems.length > 0) throw Object.assign(new Error(), { code: "setup" });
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
      await db.exec(`create policy "h1 fixtures" on storage.objects for insert to authenticated
                     with check (bucket_id = '${PUBLISHED}')`);
      try {
        for (const c of withFile) await allow("owner", "upload", c, { bytes: c.bytes });
      } finally {
        await db.exec('drop policy "h1 fixtures" on storage.objects');
      }
      await verifySetup();
      if (problems.length > 0) throw Object.assign(new Error(), { code: "fixtures" });
    });

    await row("setup", 4, "Every kind of request works where it is allowed", async () => {
      const at = (name) => ({ name: `control ${name}`, bucket: CONTROL, path: `c/${name}.png` });
      const steps = [
        ["upload", CONTROL_FILE], ["upsert", CONTROL_FILE], ["replace", CONTROL_FILE],
        ["download", CONTROL_FILE], ["info", CONTROL_FILE], ["transform", CONTROL_FILE],
        ["sign", CONTROL_FILE], ["signMany", CONTROL_FILE],
        ["list", { bucket: CONTROL, path: "c" }], ["listV2", { bucket: CONTROL, path: "c/" }],
        ["signUpload", at("signed")], ["copy", CONTROL_FILE, { to: at("copied") }],
        ["move", at("copied"), { to: at("moved") }], ["resumable", at("resumable")], ["s3", at("s3")],
        ["remove", at("moved")],
      ];
      for (const [kind, target, options] of steps) {
        const { answer } = await ask("owner", kind, target, options);
        if (isOff(kind)) controls[kind] = answer === "refused" ? "off" : "missing";
        else controls[kind] = answer === "access" ? "works" : "missing";
      }
      await ask("owner", "upload", at("single"));
      controls.removeOne = (await ask("owner", "removeOne", at("single"))).answer === "access" ? "works" : "missing";
      for (const [kind, result] of Object.entries(controls)) {
        check(result !== "missing", isOff(kind) ? `${kind} was declared off and is not` : `${kind} did not work`);
      }
    });

    // ── H1: the published bucket ──────────────────────────────────────────────

    await row("H1", 1, "Nobody uploads, in any folder", () =>
      unchanged(async () => {
        for (const as of readers) {
          for (const at of [unknown, copies.pending, copies.live, copies.retired]) {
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
          for (const kind of ["copy", "move"]) await refuse(as, kind, CONTROL_FILE, { to: unknown });
          for (const kind of ["resumable", "s3"]) await refuse(as, kind, unknown);
        }
      }));

    await row("H1", 3, "Nobody makes an upload link", () =>
      unchanged(async () => {
        for (const as of readers) {
          for (const at of [unknown, copies.pending, copies.live]) await refuse(as, "signUpload", at);
        }
      }));

    await row("H1", 4, "Anyone downloads and signs the live photo by its name", async () => {
      for (const as of readers) {
        const got = await allow(as, "download", copies.live);
        check(sha256(got.bytes) === sha256(copies.live.bytes), `${as}: the downloaded photo differs`);
        const signed = await allow(as, "sign", copies.live);
        const path = signed.json?.signedURL;
        if (typeof path !== "string" || !path.startsWith("/object/sign/")) {
          problems.push(`${as}: no signed link`);
          continue;
        }
        const opened = await client.storage({ method: "GET", url: path });
        note("link", "open", "live", opened.status, readAnswer("other", opened));
        check(sha256(opened.bytes) === sha256(copies.live.bytes), `${as}: the linked photo differs`);
      }
    });

    await row("H1", 5, "Other photos are refused exactly like ones that never existed", async () => {
      for (const as of readers) {
        for (const kind of ["download", "sign"]) {
          const answers = new Set();
          for (const at of [unknown, copies.pendingFile, copies.retired, copies.abandoned]) {
            const { status, json } = await refuse(as, kind, at);
            answers.add(JSON.stringify([status, json]).replaceAll(at.path, "<path>"));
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
          await refuse(as, "listV2", at.path ? { ...at, path: `${at.path}/` } : at);
        }
      }
    });

    await row("H1", 7, "No bulk signing, details or resizing", async () => {
      for (const as of readers) {
        for (const kind of ["signMany", "info", "transform"]) await refuse(as, kind, copies.live);
      }
    });

    await row("H1", 8, "The public address does not work", async () => {
      for (const prefix of ["/object/public", "/render/image/public"]) {
        await refuseOther("anon", `GET ${prefix}`, (token) =>
          client.storage({ method: "GET", url: `${prefix}/${PUBLISHED}/${copies.live.path}` }, token));
      }
    });

    await row("H1", 9, "Unpublishing stops new downloads and links at once", async () => {
      const publish = (value) =>
        db.query("update h0h1.copies set published = $1 where id = $2 returning id", [value, copies.live.id]);
      await publish(false);
      try {
        for (const as of readers) {
          for (const kind of ["download", "sign"]) await refuse(as, kind, copies.live);
        }
      } finally {
        await publish(true);
      }
      await allow("anon", "download", copies.live);
    });

    const dataApi = async (as, label, url, headers) =>
      refuseOther(as, label, (token) => client.data({ method: "GET", url, headers }, token), {
        // An empty list gives nothing away.
        leaked: ({ json }) => !Array.isArray(json) || json.length > 0,
      });

    await row("H1", 10, "Storage's own table is not reachable through the Data API", async () => {
      for (const as of readers) {
        await dataApi(as, "storage.objects", "/objects?select=name", { "accept-profile": "storage" });
        await dataApi(as, "objects", "/objects?select=name");
      }
    });

    // ── H0: the publisher ─────────────────────────────────────────────────────

    await row("H0", 1, "The publisher's token is accepted", async () => {
      const { status, json } = await commit("publisher", randomUUID());
      check(status === 200 && json === "refused", "the token or the function did not work");
    });

    await row("H0", 2, "It uploads to a pending copy", async () => {
      await allow("publisher", "upload", copies.pending, { bytes: copies.pending.bytes });
    });

    await row("H0", 3, "It uploads nowhere else", () =>
      unchanged(async () => {
        for (const at of [copies.expired, copies.ineligible, copies.live, copies.retired, unknown]) {
          await refuse("publisher", "upload", at);
        }
      }));

    await row("H0", 4, "It overwrites nothing", () =>
      unchanged(async () => {
        for (const at of [copies.pending, copies.live]) {
          await refuse("publisher", "upload", at);
          await refuse("publisher", "upsert", at);
        }
      }));

    await row("H0", 5, "Only it commits, once, and only with a file", async () => {
      await unchanged(async () => {
        for (const as of readers) await refuseCommit(as, copies.pending.id);
        const { json } = await commit("publisher", copies.empty.id);
        check(json === "refused", "a copy without a file was not refused");
      });
      check((await commit("publisher", copies.pending.id)).json === "live", "the commit did not work");
      const seen = await allow("anon", "download", copies.pending);
      check(sha256(seen.bytes) === sha256(copies.pending.bytes), "the published photo differs");
      await unchanged(async () => {
        check((await commit("publisher", copies.pending.id)).json === "refused", "a second commit was not refused");
      });
    });

    await row("H0", 6, "It cannot read, sign or list, in any state", async () => {
      for (const at of withFile) {
        for (const kind of ["download", "info", "transform", "sign", "signMany"]) await refuse("publisher", kind, at);
      }
      for (const at of folders) {
        await refuse("publisher", "list", at);
        await refuse("publisher", "listV2", at.path ? { ...at, path: `${at.path}/` } : at);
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
        `select name from storage.objects where bucket_id = '${PUBLISHED}' and name in ($1, $2)`,
        [copies.retired.path, copies.abandoned.path]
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
        const inside = { name: "control", ...CONTROL_FILE };
        const fresh = { name: "control new", bucket: CONTROL, path: "c/publisher.png" };
        for (const kind of ["upload", "signUpload", "resumable", "s3"]) await refuse("publisher", kind, fresh);
        for (const kind of ["upsert", "replace", "download", "info", "transform", "sign", "signMany", "remove", "removeOne"]) {
          await refuse("publisher", kind, inside);
        }
        await refuse("publisher", "list", { name: "control", bucket: CONTROL, path: "c" });
        await refuse("publisher", "listV2", { name: "control", bucket: CONTROL, path: "c/" });
        const bucket = (label, method, url, body, options) =>
          refuseOther("publisher", label, (token) =>
            client.storage({ method, url, ...(body && jsonBody(body)) }, token), options);
        await bucket("list buckets", "GET", "/bucket", null, {
          leaked: ({ json }) => !Array.isArray(json) || json.length > 0,
        });
        await bucket("create a bucket", "POST", "/bucket", { id: "h0-new", name: "h0-new", public: true });
        await bucket("make the bucket public", "PUT", `/bucket/${PUBLISHED}`, { id: PUBLISHED, public: true });
        await bucket("empty the bucket", "POST", `/bucket/${PUBLISHED}/empty`, {});
        await bucket("delete the bucket", "DELETE", `/bucket/${PUBLISHED}`, {});
      }));

    await row("H0", 10, "Nothing in the other APIs", async () => {
      const canary = await client.data({ method: "GET", url: "/h0_canary?select=note" }, tokenFor.owner());
      note("owner", "h0_canary", "", canary.status, "control");
      check(canary.json?.[0]?.note === "canary", "the canary has no working control");
      await dataApi("publisher", "h0_canary", "/h0_canary?select=note");
      await dataApi("publisher", "h0h1.copies", "/copies?select=path", { "accept-profile": "h0h1" });
      await dataApi("publisher", "storage.objects", "/objects?select=name", { "accept-profile": "storage" });
      await refuseOther("publisher", "GraphQL", (token) =>
        client.project({
          method: "POST", url: "/graphql/v1", ...jsonBody({ query: "{ __schema { queryType { fields { name } } } }" }),
        }, token), { leaked: ({ bytes }) => /canary|copies/i.test(bytes.toString("utf8")) });
      await refuseOther("publisher", "Auth admin", (token) =>
        client.project({ method: "GET", url: "/auth/v1/admin/users" }, token));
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
      const works = await commit("publisher", randomUUID(), token);
      check(works.status === 200, "the token did not work before the stop");
      const started = Date.now();
      await db.exec(sql.stop);
      const before = await state();
      for (;;) {
        // Here a server error also counts: the API may fail to switch to the role.
        const answers = [
          await commit("publisher", randomUUID(), token),
          await ask("publisher", "upload", copies.empty, undefined, token),
        ];
        if (answers.every(({ status }) => status >= 400)) break;
        if ((await state()) !== before) throw new UnexpectedAccess("publisher: wrote after the stop");
        if (Date.now() - started > stopWithin) throw new UnexpectedAccess("publisher: still working after the stop");
        await sleep(pollEvery);
      }
      const seconds = Math.ceil((Date.now() - started) / 1000);
      note("publisher", "stopped", "", 0, `within ${seconds} s`);
      await allow("owner", "download", CONTROL_FILE);
      await allow("anon", "download", copies.live);
    });
  } finally {
    if (installed) {
      // Whatever happened, the publisher is switched off before anyone reads the report.
      try {
        await db.exec(sql.stop);
      } catch (error) {
        rows.push({
          gate: "setup", number: 5, title: "The publisher is switched off at the end", result: "fail",
          problems: [`the stop failed (${error.code ?? error.name}); delete the project now`], evidence: [],
        });
      }
    }
  }

  return report({ rows, halted, featuresOff: config.featuresOff });
}

export function report({ rows, halted, featuresOff }) {
  const ready = rows.length > 0 && rows.every((r) => r.gate !== "setup" || r.result === "pass");
  const passed = (gate, count) => {
    const own = rows.filter((r) => r.gate === gate);
    return ready && own.length === count && own.every((r) => r.result === "pass");
  };
  return {
    // Rows 14 (key rotation) and 15 (token renewal) are decided outside this run.
    H0: passed("H0", 13) ? "CONDITIONAL" : "FAIL",
    H1: passed("H1", 10) ? "PASS" : "FAIL",
    halted,
    stillToDo: [
      "H0-14: rotate and revoke the signing key, then run the rotation command",
      "H0-15: a founder-approved way to renew the publisher's credential",
      ...featuresOff.map((name) => `repeat the ${name} rows where it is switched on, on production's plan`),
    ],
    rows,
  };
}

/** H0-14. Run after a founder has revoked the old key; the settings still hold it. */
export async function checkRotation({ config, db, client }) {
  const token = mintToken({
    key: config.signingKey, kid: config.signingKeyId, role: "authenticated", sub: randomUUID(),
  });
  const [live] = await db.query("select path from h0h1.copies where published and state = 'live' order by path limit 1");
  const old = await client.storage(REQUESTS.download(CONTROL_FILE), token);
  const service = live
    ? await client.storage(REQUESTS.download({ bucket: PUBLISHED, path: live.path }))
    : { status: 0 };
  // The same request with this key worked in the run (setup row 4), and the service is
  // up now, so a refusal is about the key.
  const ok = readAnswer("download", old) === "refused" && readAnswer("download", service) === "access";
  return { "H0-14": ok ? "pass" : "fail", oldKey: old.status, service: service.status };
}

/** Empties and removes what the setup made, if the project is kept. */
export async function cleanUp({ config, db, client, sql }) {
  const token = mintToken({
    key: config.signingKey, kid: config.signingKeyId, role: "authenticated", sub: randomUUID(),
  });
  await db.exec(`
    create policy "h1 cleanup objects" on storage.objects for all to authenticated
      using (bucket_id in ('${PUBLISHED}', '${CONTROL}'));
    create policy "h1 cleanup buckets" on storage.buckets for all to authenticated
      using (id in ('${PUBLISHED}', '${CONTROL}'));`);
  try {
    for (const bucket of [PUBLISHED, CONTROL]) {
      const files = await db.query("select name from storage.objects where bucket_id = $1", [bucket]);
      for (const { name } of files) await client.storage(REQUESTS.remove({ bucket, path: name }), token);
      await client.storage({ method: "DELETE", url: `/bucket/${bucket}`, ...jsonBody({}) }, token);
    }
  } finally {
    await db.exec(`drop policy "h1 cleanup objects" on storage.objects;
                   drop policy "h1 cleanup buckets" on storage.buckets;`);
  }
  // Refuses, and changes nothing, if a bucket is still there.
  await db.exec(sql.cleanup);
  const [{ clean }] = await db.query(`
    select not exists (select 1 from pg_roles where rolname = 'h0_publisher')
       and to_regnamespace('h0h1') is null
       and not exists (select 1 from pg_policy where polname like 'h0 %' or polname like 'h1 %') as clean`);
  return { clean };
}
