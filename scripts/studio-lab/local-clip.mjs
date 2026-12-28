/**
 * Puts one value of the Studio lab's local fictional athletes on the clipboard WITHOUT showing it. DEVELOPMENT ONLY.
 *
 *   node scripts/studio-lab/local-clip.mjs A password     (or B, and "email")
 *
 * Reads only `.studio-lab-local/identities.json`, which the local backend wrote with passwords it generated at start.
 * Prints "copied" and nothing else. Clear the clipboard afterwards.
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const [role, field] = process.argv.slice(2);
if (!["A", "B", "C", "D"].includes(role) || !["email", "password"].includes(field)) {
  console.error("usage: node scripts/studio-lab/local-clip.mjs <A|B|C|D> <email|password>");
  process.exit(2);
}
const value = JSON.parse(readFileSync(join(process.cwd(), ".studio-lab-local", "identities.json"), "utf8"))[role]?.[field];
if (typeof value !== "string" || value === "") {
  console.error("no such value: start the local backend first");
  process.exit(1);
}
const command = process.platform === "win32" ? ["clip", []] : process.platform === "darwin" ? ["pbcopy", []] : ["xclip", ["-selection", "clipboard"]];
const result = spawnSync(command[0], command[1], { input: value, shell: process.platform === "win32" });
if (result.status !== 0) { console.error("could not reach the clipboard"); process.exit(1); }
console.log("copied");
