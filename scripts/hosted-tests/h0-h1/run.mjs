/**
 * Runs gates H0 and H1 against one empty, disposable Supabase project.
 *
 * NOT APPROVED TO RUN YET. The plan is docs/proposals/h0-h1-test-plan.md. Nothing else in
 * the repository calls this file.
 *
 *   node scripts/hosted-tests/h0-h1/run.mjs init
 *   node scripts/hosted-tests/h0-h1/run.mjs check    --project <ref>   no connection
 *   node scripts/hosted-tests/h0-h1/run.mjs run      --project <ref>
 *   node scripts/hosted-tests/h0-h1/run.mjs rotation --project <ref>   after revoking the key
 *   node scripts/hosted-tests/h0-h1/run.mjs cleanup  --project <ref>
 *
 * Settings, the test signing key and results stay in .env.h0h1/, which git ignores.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { FOLDER, loadConfig, TEMPLATE } from "./config.mjs";
import { checkRotation, cleanUp, runGates } from "./gates.mjs";
import { createClient } from "./requests.mjs";
import { newSigningKey } from "./tokens.mjs";

const root = resolve(import.meta.dirname, "../../..");
const folder = join(root, FOLDER);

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
  const write = (name, value) =>
    writeFileSync(join(folder, name), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  write("signing-key.json", key);
  write("config.json", { ...TEMPLATE, signingKeyId: key.kid });
  // Keeps the database client out of the app's own dependencies.
  write("package.json", { private: true });
  console.log(`Created ${FOLDER} with a new test signing key. Fill in config.json and add ca.crt.`);
}

async function connect(config) {
  // Installed in the ignored folder: npm install --prefix .env.h0h1 pg
  const { Client } = createRequire(join(folder, "package.json"))("pg");
  const client = new Client({
    connectionString: config.databaseUrl,
    ssl: { ca: config.databaseCa, rejectUnauthorized: true },
    statement_timeout: 30_000,
  });
  await client.connect();
  return {
    query: async (text, parameters) => (await client.query(text, parameters)).rows,
    exec: async (text) => {
      try {
        await client.query(text);
      } catch (error) {
        // A file that opened its own transaction leaves it open when it fails.
        await client.query("rollback");
        throw error;
      }
    },
    close: () => client.end(),
  };
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true, options: { project: { type: "string" } },
  });
  const [command] = positionals;
  if (command === "init") return init();
  if (!["check", "run", "rotation", "cleanup"].includes(command) || !values.project) {
    throw new Error("usage: run.mjs init | check | run | rotation | cleanup, with --project <ref>");
  }

  const config = loadConfig(folder, values.project);
  if (command === "check") return console.log("The settings are acceptable. Nothing was contacted.");

  const db = await connect(config);
  try {
    const context = { config, db, client: createClient(config), sql: loadSql() };
    const work = { run: runGates, rotation: checkRotation, cleanup: cleanUp }[command];
    const result = await work(context);
    const file = join(folder, `${command}-${new Date().toISOString().replaceAll(":", "-")}.json`);
    writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
    for (const r of result.rows ?? []) {
      console.log(`${r.result.padEnd(8)} ${r.gate}-${r.number} ${r.title}`);
      for (const problem of r.problems) console.log(`           ${problem}`);
    }
    const { rows: _rows, ...summary } = result;
    void _rows;
    console.log(summary);
    const failed = result.H0 === "FAIL" || result.H1 === "FAIL" || result["H0-14"] === "fail" || result.clean === false;
    if (failed) process.exitCode = 1;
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
