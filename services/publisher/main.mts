/**
 * The publisher as a program of its own. See README.md beside it.
 *
 *   node services/publisher/main.mts serve     answers publish and check requests until it is stopped
 *   node services/publisher/main.mts cleanup   looks once for copies nobody needs, and ends
 */
import { runCleanup } from "./cleanup.mts";
import { readConfig } from "./config.mts";
import { consoleLog as log } from "./log.mts";
import { createPlatform } from "./platform.mts";
import { selfCheckProblems } from "./self-check.mts";
import { startPublisherServer } from "./server.mts";

const command = process.argv[2];
if (command !== "serve" && command !== "cleanup") {
  console.error("say serve or cleanup");
  process.exit(2);
}
try {
  const config = readConfig(process.env, process.execArgv);
  // Nothing this program starts inherits the secret, and nothing prints it by accident.
  delete process.env.PUBLISHER_ROLE_KEY;
  const platform = createPlatform(config);
  const problems = await selfCheckProblems(platform);
  if (problems.length > 0) throw new Error(problems.join("; "));

  let stopping = false;
  if (command === "cleanup") {
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { stopping = true; });
    const report = await runCleanup({ platform, mode: config.cleanup, log, stopped: () => stopping });
    process.exitCode = report.complete && report.unsettled === 0 ? 0 : 1;
  } else {
    const server = await startPublisherServer(config, log);
    log({ event: "listening", url: server.url });
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { log({ event: "stopping" }); void server.close(); });
  }
} catch (error) {
  log({ event: "not-started", reason: error instanceof Error ? error.message : "unknown" });
  process.exitCode = 1;
}
