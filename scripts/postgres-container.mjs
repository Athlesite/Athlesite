/**
 * A real PostgreSQL 17 server for tests, in a throwaway Docker container.
 *
 * ISOLATED BY CONSTRUCTION. The container has no network at all: nothing can reach
 * it and it can reach nothing, so it cannot be pointed at a hosted project. It has
 * no password, secret or published port. Tests talk to it through `docker exec`,
 * its data lives in memory, and it is removed when the tests end.
 *
 * It is plain PostgreSQL, not Supabase. There is no Auth, Storage or Data API, and
 * roles such as `authenticated` exist only if a test creates them.
 *
 * Uses the container's own `psql`, so the project needs no database client.
 *
 * Without Docker, and never in CI, ATHLESITE_LOCAL_PG_BIN selects postgres-local.mjs instead.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { startLocalPostgres } from "./postgres-local.mjs";

/** Pinned by digest, so the server changes only when this line does. */
export const POSTGRES_IMAGE =
  "postgres:17.12@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9";

/**
 * In CI these tests must run, and a missing Docker is a failure. Elsewhere they are
 * skipped unless asked for, because a developer machine may not have Docker.
 */
export const RUN_POSTGRES_TESTS =
  process.env.CI === "true" || process.env.ATHLESITE_POSTGRES_TESTS === "1";

/**
 * Limits on the server itself, so that no test can hang: a statement that runs or waits too long
 * fails with its own code (57014, 55P03), and a forgotten open transaction ends its connection
 * (25P03). Longer than anything the tests do on purpose. A test may set shorter ones.
 *
 * Notices are off: they share stderr with the error that a test needs to read. Each line of the
 * server's own log starts with the connection's process and the code, for `readEnding`.
 */
export const SERVER_SETTINGS = [
  "statement_timeout=60s", "lock_timeout=30s", "idle_in_transaction_session_timeout=60s",
  "client_min_messages=error", "log_line_prefix=%p:%e:",
];

/** Longer than the server's own limits, which give a better answer. Only then is psql killed. */
const STATEMENT_DEADLINE = 90_000;
const CLOSE_DEADLINE = 10_000;

/** For every psql: each error is printed with its code, also one that ends the connection. */
export const PSQL_OPTIONS = ["-X", "-q", "-A", "-t", "-v", "VERBOSITY=verbose"];

/** Installed PostgreSQL programs to use instead of Docker (postgres-local.mjs). Never in CI. */
const LOCAL_BIN = process.env.CI === "true" ? undefined : process.env.ATHLESITE_LOCAL_PG_BIN;

function docker(args, { input, timeout = 60_000 } = {}) {
  const result = spawnSync("docker", args, { input, timeout, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`docker ${args[0]} failed (${result.status}): ${result.stderr.slice(-2000)}`);
  }
  return result.stdout.trim();
}

/** A value as an SQL literal. Relies on standard_conforming_strings, the default. */
function literal(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value !== "string" || value.includes("\0")) throw new TypeError("unsupported value");
  return `'${value.replaceAll("'", "''")}'`;
}

const withParameters = (statement, parameters) =>
  statement.replace(/\$(\d+)/g, (_, n) => literal(parameters[Number(n) - 1]));

const SEVERITY = /^(?:ERROR|FATAL|PANIC): {2}(?:(\w{5}): )?/;
/** What verbose psql prints after a DETAIL. LOCATION always comes, and always last. */
const AFTER_DETAIL =
  /^(HINT|QUERY|CONTEXT|SCHEMA NAME|TABLE NAME|COLUMN NAME|DATATYPE NAME|CONSTRAINT NAME|LOCATION): {2}/;

/**
 * The error in what psql wrote to stderr: its code and its DETAIL, each undefined if not there.
 * Only those: psql also prints the statement and its context, which stay out of the error.
 *
 * The first error is read, because one statement ends at its first. A line inside the detail that
 * looks like the start of another error is therefore part of the detail. psql does not mark its
 * fields, so a detail with a line that looks exactly like a later field is cut there. None of
 * ours has one.
 */
export function readError(stderr) {
  const lines = stderr.split(/\r?\n/);
  const from = lines.findIndex((line) => SEVERITY.test(line));
  if (from < 0) return { code: undefined, detail: undefined };
  const code = SEVERITY.exec(lines[from])[1];
  const at = lines.findIndex((line, index) => index > from && line.startsWith("DETAIL:  "));
  if (at < 0) return { code, detail: undefined };
  const next = lines.findIndex((line, index) => index > at && AFTER_DETAIL.test(line));
  // Without a later field, the text ends with psql's own line break, which is not the detail's.
  const end = next >= 0 ? next : lines.at(-1) === "" ? lines.length - 1 : lines.length;
  return { code, detail: lines.slice(at, end).join("\n").slice("DETAIL:  ".length) };
}

/** Why the server ended the connection of process `pid`: the code in its own log, or undefined. */
export function readEnding(log, pid) {
  return [...log.matchAll(/^(\d+):(\w{5}):FATAL: /gm)].findLast((line) => line[1] === String(pid))?.[2];
}

/**
 * Waits for the server to say why it ended that connection. No answer in time is an error, never a
 * guess: a connection can also be lost for reasons the server does not know.
 */
export async function endingOf(readLog, pid, patience = 5_000) {
  for (const until = Date.now() + patience; ;) {
    const code = readEnding(readLog(), pid);
    if (code) return code;
    if (Date.now() > until) throw new Error(`no reason in the server's log for the end of connection ${pid}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * One connection: a psql process fed through stdin. Statements run in order.
 *
 * Every wait ends. If neither the statement nor the server's own limits do it within `deadline`,
 * psql is killed and this and every later statement fails with code CLIENT_DEADLINE.
 */
export class Session {
  #process;
  #deadline;
  #output = "";
  #errors = "";
  #waiting = null;
  #ended = null;
  #queue = Promise.resolve();

  constructor(command, args, options, { deadline = STATEMENT_DEADLINE } = {}) {
    this.#deadline = deadline;
    this.#process = spawn(command, args, options);
    this.#process.stdout.setEncoding("utf8").on("data", (text) => {
      this.#output += text;
      this.#settle();
    });
    this.#process.stderr.setEncoding("utf8").on("data", (text) => {
      this.#errors += text;
      this.#settle();
    });
    // An error that ends the connection never reaches the markers, so its code is read here.
    this.#process.on("close", () => this.#fail(Object.assign(
      new Error(`psql ended: ${this.#errors.slice(-2000)}`), readError(this.#errors)
    )));
    this.#process.on("error", (error) => this.#fail(error));
    // A closed pipe says less than why psql ended, which "close" reports right after it.
    this.#process.stdin.on("error", () => {});
  }

  #fail(error) {
    this.#ended ??= error;
    clearTimeout(this.#waiting?.timer);
    this.#waiting?.reject(this.#ended);
    this.#waiting = null;
  }

  #settle() {
    if (!this.#waiting) return;
    const { marker, timer, resolve, reject } = this.#waiting;
    // Whole lines only: a marker can arrive in pieces, and what is left of one would be read as
    // part of the next statement's answer. The two streams arrive in any order, so the
    // statement is over when both have it.
    const output = new RegExp(`^${marker} (true|false) (\\w{5})\\r?\\n`, "m").exec(this.#output);
    const errors = new RegExp(`^${marker}\\r?\\n`, "m").exec(this.#errors);
    if (!output || !errors) return;
    const text = this.#output.slice(0, output.index);
    const { detail } = readError(this.#errors.slice(0, errors.index));
    this.#output = this.#output.slice(output.index + output[0].length);
    this.#errors = this.#errors.slice(errors.index + errors[0].length);
    clearTimeout(timer);
    this.#waiting = null;
    if (output[1] === "false") return resolve(text);
    reject(Object.assign(new Error(`PostgreSQL error ${output[2]}`), { code: output[2], detail }));
  }

  /** Runs exactly one statement and resolves with what psql printed. */
  #send(statement) {
    const result = this.#queue.then(
      () =>
        new Promise((resolve, reject) => {
          if (this.#ended) return reject(this.#ended);
          const marker = `done-${randomUUID()}`;
          const timer = setTimeout(() => {
            this.#fail(Object.assign(new Error(`no answer from psql in ${this.#deadline} ms`), { code: "CLIENT_DEADLINE" }));
            this.#process.kill("SIGKILL");
          }, this.#deadline);
          this.#waiting = { marker, timer, resolve, reject };
          this.#process.stdin.write(`${statement}\n;\n\\echo ${marker} :ERROR :SQLSTATE\n\\warn ${marker}\n`);
        })
    );
    this.#queue = result.catch(() => {});
    return result;
  }

  /** A single statement whose rows are not needed, such as `set role`. $1-style only when parameters are given. */
  async run(statement, parameters) {
    await this.#send(parameters ? withParameters(statement, parameters) : statement);
  }

  /** A single SELECT, with $1-style parameters. Rows come back as plain objects. */
  async query(select, parameters = []) {
    const statement = withParameters(select, parameters);
    const text = await this.#send(
      `select coalesce(json_agg(row_to_json(result)), '[]'::json) from (\n${statement}\n) as result`
    );
    return { rows: JSON.parse(text) };
  }

  async close() {
    if (this.#process.exitCode !== null || this.#process.signalCode !== null) return;
    const closed = new Promise((resolve) => this.#process.once("close", resolve));
    const timer = setTimeout(() => this.#process.kill("SIGKILL"), CLOSE_DEADLINE);
    this.#process.stdin.end("\\q\n");
    await closed;
    clearTimeout(timer);
  }
}

export async function startPostgres() {
  if (LOCAL_BIN) {
    return startLocalPostgres(LOCAL_BIN, {
      openSession: (...process) => new Session(...process),
      endingOf,
      settings: SERVER_SETTINGS,
      psqlOptions: PSQL_OPTIONS,
    });
  }
  const name = `athlesite-test-${randomUUID()}`;
  docker(
    [
      "run", "--detach", "--rm", "--name", name,
      "--network", "none",
      "--tmpfs", "/var/lib/postgresql/data",
      // No password is needed where nothing can connect from outside.
      "--env", "POSTGRES_HOST_AUTH_METHOD=trust",
      POSTGRES_IMAGE,
      ...SERVER_SETTINGS.flatMap((setting) => ["-c", setting]),
    ],
    { timeout: 180_000 }
  );
  const stop = () => docker(["rm", "--force", name]);

  try {
    // First start runs a temporary server that does not listen on TCP, so asking over
    // the container's own loopback waits for the real one.
    const deadline = Date.now() + 60_000;
    for (;;) {
      const ready = spawnSync("docker", [
        "exec", name, "pg_isready", "--quiet", "--host", "127.0.0.1", "--username", "postgres",
      ], { timeout: 10_000 });
      if (ready.status === 0) break;
      if (Date.now() > deadline) throw new Error("PostgreSQL did not become ready");
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  } catch (error) {
    stop();
    throw error;
  }

  return {
    /** Runs a whole SQL file in one transaction, as a migration would be. */
    load: (sql) =>
      docker(
        [
          "exec", "-i", name,
          "psql", "-X", "-q", "-U", "postgres", "-d", "postgres",
          "-v", "ON_ERROR_STOP=1", "--single-transaction", "-f", "-",
        ],
        { input: sql }
      ),
    /** `login` is another role than the owner. The container trusts it without its password. */
    connect: (limits, login) =>
      new Session("docker", [
        "exec", "-i", name, "psql", ...PSQL_OPTIONS, "-U", login?.user ?? "postgres", "-d", "postgres",
      ], undefined, limits),
    endingOf: (pid, patience) => endingOf(() => {
      // PostgreSQL logs to stderr, which `docker` above does not return.
      const { status, stdout, stderr } = spawnSync("docker", ["logs", name], { timeout: 10_000, encoding: "utf8" });
      if (status !== 0) throw new Error("the server's log could not be read");
      return `${stdout}\n${stderr}`;
    }, pid, patience),
    image: () => docker(["image", "inspect", "--format", "{{json .RepoDigests}}", POSTGRES_IMAGE]),
    stop,
  };
}
