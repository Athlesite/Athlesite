/**
 * Reads the lab's settings file on the server. LOCAL DEVELOPMENT ONLY; imported by the development page only, behind
 * its NODE_ENV check, so it is never in a production build (scripts/studio-lab/check-production-build.mjs).
 *
 * Returns whatever the file holds, or null when it is missing or is not JSON: the resolver decides what that means.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function readLabSettings(root: string = process.cwd()): unknown {
  try {
    return JSON.parse(readFileSync(join(root, ".studio-lab-local", "settings.json"), "utf8"));
  } catch {
    return null;
  }
}
