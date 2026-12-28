/**
 * Before it does anything: can this key do exactly what the publisher needs? The database compares what its role was given with the
 * list in db/m1/09 (publisher_access_problems), and one right too many, one missing, or no answer stops the program here. What that list
 * leaves out, and why, is in README.md. A few requests
 * are then tried as well, so that this does not rest on one function's word. It reads no athlete's data: the one question it asks about
 * somebody is about an account that does not exist.
 *
 * It says what was true at the start. A right that is given later is found at the next start.
 */
import type { Platform } from "./platform.mts";

const NOBODY = "00000000-0000-4000-8000-000000000000";
const LIMIT_MS = 10_000;
/** Tables this key must be refused, by the database itself. */
export const FORBIDDEN_TABLES = ["athlete_profiles", "athlete_profile_drafts", "published_media", "athlete_participation", "pilot_invites", "account_deletions"];

export async function selfCheckProblems(platform: Platform): Promise<string[]> {
  const problems: string[] = [];
  const rights = await platform.asPublisher("publisher_access_problems", {}, LIMIT_MS);
  if (rights.kind !== "ok" || !Array.isArray(rights.value) || !rights.value.every((p) => typeof p === "string")) problems.push("this key may not ask what it may do");
  else problems.push(...rights.value.slice(0, 20), ...(rights.value.length > 20 ? [`and ${rights.value.length - 20} more`] : []));
  const review = { p_draft_id: NOBODY, p_draft_revision: 1, p_live_id: NOBODY, p_live_revision: 1, p_hero_sha256: null };
  const may = await platform.asPublisher("publication_status", { p_owner: NOBODY, ...review }, LIMIT_MS);
  if (may.kind !== "ok") problems.push("this key may not ask publication_status");
  const begin = await platform.asPublisher("begin_publication", review, LIMIT_MS);
  if (begin.kind !== "refused" || begin.code !== "42501") problems.push("this key was not refused begin_publication");
  for (const table of FORBIDDEN_TABLES) {
    const answer = await platform.tryTable(table, LIMIT_MS);
    // "Not found" would only mean that this address does not serve it.
    if (answer?.code !== "42501") problems.push(`this key was not refused the table ${table}`);
  }
  return problems;
}
