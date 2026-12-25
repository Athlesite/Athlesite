/**
 * The same throwaway PostgreSQL 17 server as postgres-container.mjs, for a machine that has
 * PostgreSQL installed but no Docker. Opt-in: ATHLESITE_LOCAL_PG_BIN=<folder holding initdb>,
 * together with ATHLESITE_POSTGRES_TESTS=1. CI always uses the pinned container.
 *
 * ISOLATION. Only the installed programs are used, never an installed server or database:
 *   - a new cluster in a new temporary folder, deleted afterwards;
 *   - listening on 127.0.0.1 only, on a port the system reports free;
 *   - a random password, given to this process's own psql and to nothing else;
 *   - PG* variables of the machine are dropped, so none can point psql somewhere else;
 *   - before any test runs, the server must report the new folder as its own data folder.
 * If any of that fails, starting fails. There is no fallback to another server.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

const samePath = (a, b) =>
  realpathSync.native(a).toLowerCase() === realpathSync.native(b).toLowerCase();

/**
 * `openSession(command, args, options, limits)` starts one psql connection. `settings` are the
 * server's, as name=value, and `psqlOptions` are for each connection: both the container's own.
 */
export async function startLocalPostgres(bin, { openSession, endingOf, settings, psqlOptions }) {
  const program = (name) => join(bin, name);
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^PG/i.test(name))
  );
  const run = (name, args, { input, env = clean, detached = false } = {}) => {
    const result = spawnSync(program(name), args, {
      input,
      env,
      encoding: "utf8",
      timeout: 120_000,
      windowsHide: true,
      // The server inherits these. A pipe would keep pg_ctl from ever finishing.
      ...(detached && { stdio: "ignore" }),
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`${name} failed (${result.status}): ${(result.stderr ?? "").slice(-2000)}`);
    }
    return (result.stdout ?? "").trim();
  };

  const version = run("postgres", ["--version"]);
  if (!/ 17\./.test(version)) throw new Error(`PostgreSQL 17 needed, found ${version}`);

  const folder = mkdtempSync(join(tmpdir(), "athlesite-pg-"));
  const data = join(folder, "data");
  const password = randomBytes(24).toString("hex");
  let started = false;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    process.off("exit", stop);
    try {
      if (started) run("pg_ctl", ["stop", "-D", data, "-m", "immediate", "-w"], { detached: true });
    } finally {
      rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  };
  process.on("exit", stop);

  try {
    const port = await freePort();
    const passwordFile = join(folder, "password");
    writeFileSync(passwordFile, password, { mode: 0o600 });
    run("initdb", [
      "-D", data, "-U", "postgres", "-A", "scram-sha-256", `--pwfile=${passwordFile}`,
      "--encoding=UTF8", "--locale=C", "--no-sync",
      "-c", "listen_addresses=127.0.0.1", "-c", `port=${port}`,
      "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off",
      ...settings.flatMap((setting) => ["-c", setting]),
    ]);
    rmSync(passwordFile);

    started = true;
    run("pg_ctl", ["start", "-D", data, "-l", join(folder, "log"), "-w", "-t", "60"], {
      detached: true,
    });

    const env = { ...clean, PGPASSWORD: password, PGCLIENTENCODING: "UTF8" };
    const targetFor = (user) => ["-h", "127.0.0.1", "-p", String(port), "-U", user, "-d", "postgres"];
    const target = targetFor("postgres");
    const reported = run("psql", [...psqlOptions, ...target, "-c", "show data_directory"], { env });
    if (!samePath(reported, data)) throw new Error("connected to a server this test did not create");

    return {
      load: (sql) =>
        run("psql", ["-X", "-q", ...target, "-v", "ON_ERROR_STOP=1", "--single-transaction", "-f", "-"], {
          env,
          input: sql,
        }),
      /** `login` is another role than the owner: { user, password }. */
      connect: (limits, login) =>
        openSession(program("psql"), [...psqlOptions, ...(login ? targetFor(login.user) : target)], {
          env: login ? { ...env, PGPASSWORD: login.password } : env, windowsHide: true,
        }, limits),
      endingOf: (pid, patience) => endingOf(() => readFileSync(join(folder, "log"), "utf8"), pid, patience),
      image: () => `none: ${version}, local throwaway cluster`,
      stop,
    };
  } catch (error) {
    stop();
    throw error;
  }
}
