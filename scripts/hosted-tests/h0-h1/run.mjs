/**
 * Runs gates H0 and H1 against one empty, disposable Supabase project.
 *
 * NOT APPROVED TO RUN YET. The plan is docs/proposals/h0-h1-test-plan.md. Nothing else in
 * the repository calls this file.
 *
 *   node scripts/hosted-tests/h0-h1/run.mjs init
 *   node scripts/hosted-tests/h0-h1/run.mjs check    --project <ref>   connects to nothing
 *   node scripts/hosted-tests/h0-h1/run.mjs run      --project <ref>
 *   node scripts/hosted-tests/h0-h1/run.mjs stop     --project <ref>   after a crash
 *   node scripts/hosted-tests/h0-h1/run.mjs cleanup  --project <ref>   to run again
 *   node scripts/hosted-tests/h0-h1/run.mjs rotation-baseline --project <ref>   H0-14, before any key change
 *   node scripts/hosted-tests/h0-h1/run.mjs rotation --project <ref>            H0-14, after revoking the key
 *
 * Settings, the test signing key and results stay in .env.h0h1/, which git ignores.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { databaseOptions, FOLDER, loadConfig, TEMPLATE } from "./config.mjs";
import { cleanUp, runSafely, stop, switchOffAfterInterrupt } from "./gates.mjs";
import { createClient } from "./requests.mjs";
import { checkRotation, rotationBaseline } from "./rotation.mjs";
import { newSigningKey } from "./tokens.mjs";

const root = resolve(import.meta.dirname, "../../..");
const folder = join(root, FOLDER);
const markFile = join(folder, "mark.json");
const save = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });

const readSql = (name) => readFileSync(join(root, "docs/proposals/h0-h1", name), "utf8");
export const loadSql = () => ({
  preflight: readSql("00-preflight.sql"),
  setup: readSql("01-setup.sql"),
  verify: readSql("02-verify.sql"),
  stop: readSql("03-stop.sql"),
  cleanup: readSql("04-cleanup.sql"),
});

function init() {
  if (existsSync(folder)) throw new Error(`${FOLDER} already exists; nothing was changed`);
  mkdirSync(folder, { mode: 0o700 });
  const key = newSigningKey();
  save(join(folder, "signing-key.json"), key);
  save(join(folder, "config.json"), { ...TEMPLATE, signingKeyId: key.kid });
  // Keeps the database client out of the app's own dependencies.
  save(join(folder, "package.json"), { private: true });
  console.log(`Created ${FOLDER} with a new test signing key. Fill in config.json and add ca.crt.`);
}

async function connect(config) {
  // Installed in the ignored folder. Install scripts stay off: the key is next to it.
  //   npm install --prefix .env.h0h1 --ignore-scripts --save-exact pg@8.16.3
  const { Client } = createRequire(join(folder, "package.json"))("pg");
  const client = new Client(databaseOptions(config));
  // A lost connection must reach the code that switches off, not end the process.
  client.on("error", () => {});
  await client.connect();
  return {
    query: async (text, parameters) => (await client.query(text, parameters)).rows,
    exec: async (text) => {
      try {
        await client.query(text);
      } catch (error) {
        // A file that opened its own transaction leaves it open when it fails.
        await client.query("rollback").catch(() => {});
        throw error;
      }
    },
    close: () => client.end().catch(() => {}),
  };
}

const MAY_BE_ON = "THE PUBLISHER MAY STILL BE ON. Run the stop command, or delete the project now.";

/** Progress has its own file, so a failed run keeps its evidence. */
export const progressFile = (file) => file.replace(/\.json$/, "-progress.json");

/**
 * Only the rotation check reads the baseline. A damaged file must never get in the way of
 * switching the publisher off or of cleaning up.
 */
export function readBaseline(command, path) {
  if (command !== "rotation" || !existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // The parser's own message quotes the file.
    throw new Error("the baseline file is damaged; an H0-14 result would prove nothing");
  }
}

/** Whether the command ends with an error code. Inconclusive is not success. */
export const unsuccessful = (command, result) =>
  ["H0", "H1"].some((gate) => result[gate] === "FAIL")
  || (command === "rotation" && result["H0-14"] !== "pass")
  || result["H0-14-baseline"] === "refused"
  || result.clean === false
  || result.publisherOff === false;

/** Warns first, then saves, then shows the result. */
export function publish(result, file, { write = save, log = console.log, warn = console.error } = {}) {
  if (result.publisherOff === false) warn(MAY_BE_ON);
  write(file, result);
  for (const r of result.rows ?? []) {
    log(`${r.result.padEnd(8)} ${r.gate}-${r.number} ${r.title}`);
    for (const problem of r.problems) log(`           ${problem}`);
  }
  const { rows: _rows, ...summary } = result;
  void _rows;
  log(summary);
}

/** Ctrl+C or closing the window once the setup has started. */
function stopOnInterrupt(config, sql, first) {
  let started = false;
  const interrupt = async () => {
    if (!started) process.exit(130);
    console.error("Interrupted. Switching the publisher off.");
    try {
      // Ends whatever the run was doing. The server undoes an unfinished setup.
      await Promise.race([first.close(), new Promise((resolve) => setTimeout(resolve, 2_000))]);
      const db = await connect(config);
      console.error((await switchOffAfterInterrupt(db, sql)) ? "It is off." : MAY_BE_ON);
    } catch {
      console.error(MAY_BE_ON);
    }
    process.exit(130);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.once(signal, interrupt);
  return () => {
    started = true;
  };
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true, options: { project: { type: "string" } },
  });
  const [command] = positionals;
  if (command === "init") return init();
  if (!["check", "run", "stop", "cleanup", "rotation-baseline", "rotation"].includes(command) || !values.project) {
    throw new Error("usage: run.mjs init | check | run | stop | cleanup | rotation-baseline | rotation, with --project <ref>");
  }

  const config = loadConfig(folder, values.project);
  if (command === "check") return console.log("The settings are acceptable. Nothing was contacted.");

  const sql = loadSql();
  const db = await connect(config);
  try {
    const context = { config, db, client: createClient(config), sql };
    const file = join(folder, `${command}-${new Date().toISOString().replaceAll(":", "-")}.json`);
    let result;
    if (command === "run") {
      console.log("If this stops before it finishes, run the stop command or delete the project.");
      result = await runSafely({
        ...context,
        reconnect: () => connect(config),
        onAttempt: stopOnInterrupt(config, sql, db),
        saveMark: (mark) => save(markFile, { mark }),
        onRow: (rows) => save(progressFile(file), { rows }),
      });
    } else {
      const mark = existsSync(markFile) ? JSON.parse(readFileSync(markFile, "utf8")).mark : undefined;
      const commands = { stop, cleanup: cleanUp, "rotation-baseline": rotationBaseline, rotation: checkRotation };
      const baselineFile = join(folder, "rotation-baseline.json");
      const baseline = readBaseline(command, baselineFile);
      result = await commands[command]({ ...context, mark, baseline });
      // Written only when the check succeeded, so a failed attempt keeps the good one.
      if (result.baseline) save(baselineFile, result.baseline);
    }
    publish(result, file);
    if (unsuccessful(command, result)) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  main().catch((error) => {
    // Connection errors name the host, so only their code is shown.
    console.error(error.code ? `stopped: ${error.code}` : error.message);
    process.exitCode = 1;
  });
}
