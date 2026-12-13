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
 */
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

/** Pinned by digest, so the server changes only when this line does. */
export const POSTGRES_IMAGE =
  "postgres:17.12@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9";

/**
 * In CI these tests must run, and a missing Docker is a failure. Elsewhere they are
 * skipped unless asked for, because a developer machine may not have Docker.
 */
export const RUN_POSTGRES_TESTS =
  process.env.CI === "true" || process.env.ATHLESITE_POSTGRES_TESTS === "1";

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

/** One connection: a psql process fed through stdin. Statements run in order. */
class Session {
  #process;
  #output = "";
  #errors = "";
  #waiting = null;
  #ended = null;
  #queue = Promise.resolve();

  constructor(container) {
    this.#process = spawn("docker", [
      "exec", "-i", container,
      "psql", "-X", "-q", "-A", "-t", "-U", "postgres", "-d", "postgres",
    ]);
    this.#process.stdout.setEncoding("utf8").on("data", (text) => {
      this.#output += text;
      this.#settle();
    });
    this.#process.stderr.setEncoding("utf8").on("data", (text) => {
      this.#errors = (this.#errors + text).slice(-2000);
    });
    this.#process.on("close", () => this.#fail(new Error(`psql ended: ${this.#errors}`)));
    this.#process.on("error", (error) => this.#fail(error));
    this.#process.stdin.on("error", (error) => this.#fail(error));
  }

  #fail(error) {
    this.#ended ??= error;
    this.#waiting?.reject(error);
    this.#waiting = null;
  }

  #settle() {
    if (!this.#waiting) return;
    const { marker, resolve, reject } = this.#waiting;
    const match = new RegExp(`^${marker} (true|false) (\\w{5})\\r?\\n`, "m").exec(this.#output);
    if (!match) return;
    const text = this.#output.slice(0, match.index);
    this.#output = "";
    this.#waiting = null;
    if (match[1] === "false") return resolve(text);
    reject(Object.assign(new Error(`PostgreSQL error ${match[2]}`), { code: match[2] }));
  }

  /** Runs exactly one statement and resolves with what psql printed. */
  #send(statement) {
    const result = this.#queue.then(
      () =>
        new Promise((resolve, reject) => {
          if (this.#ended) return reject(this.#ended);
          const marker = `done-${randomUUID()}`;
          this.#waiting = { marker, resolve, reject };
          this.#process.stdin.write(`${statement}\n;\n\\echo ${marker} :ERROR :SQLSTATE\n`);
        })
    );
    this.#queue = result.catch(() => {});
    return result;
  }

  /** A single statement whose rows are not needed, such as `set role`. */
  async run(statement) {
    await this.#send(statement);
  }

  /** A single SELECT, with $1-style parameters. Rows come back as plain objects. */
  async query(select, parameters = []) {
    const statement = select.replace(/\$(\d+)/g, (_, n) => literal(parameters[Number(n) - 1]));
    const text = await this.#send(
      `select coalesce(json_agg(row_to_json(result)), '[]'::json) from (\n${statement}\n) as result`
    );
    return { rows: JSON.parse(text) };
  }

  async close() {
    if (this.#process.exitCode !== null) return;
    const closed = new Promise((resolve) => this.#process.once("close", resolve));
    this.#process.stdin.end("\\q\n");
    await closed;
  }
}

export async function startPostgres() {
  const name = `athlesite-test-${randomUUID()}`;
  docker(
    [
      "run", "--detach", "--rm", "--name", name,
      "--network", "none",
      "--tmpfs", "/var/lib/postgresql/data",
      // No password is needed where nothing can connect from outside.
      "--env", "POSTGRES_HOST_AUTH_METHOD=trust",
      POSTGRES_IMAGE,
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
      ]);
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
    connect: () => new Session(name),
    image: () => docker(["image", "inspect", "--format", "{{json .RepoDigests}}", POSTGRES_IMAGE]),
    stop,
  };
}
