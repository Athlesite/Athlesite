/**
 * What the project's API says about private drafts (M1) and an open deletion.
 *
 * `own_deletion_is_open()` (db/m1/04_publishing.sql) answers for whoever holds the token. The
 * orchestrator proves the token's identity immediately before asking.
 *
 * `not-installed` is EVIDENCE, NOT PERMISSION. It means the API says that both the function and the
 * draft table do not exist. An out-of-date API could say so too, so it never lets a deletion go ahead
 * by itself: the orchestrator also needs a founder's explicit authorization for that one project.
 * Anything unclear is "unknown", which stops a deletion.
 */

/** PostgREST's codes for "no such function" and "no such table"; 42P01 is PostgreSQL's own. */
const NO_FUNCTION = ["PGRST202"];
const NO_TABLE = ["PGRST205", "42P01"];

const isMissing = (response, codes) =>
  response.status === 404 && response.parsed === true && codes.includes(response.json?.code);

/**
 * @param {{ api: Function, token: string | null | undefined }} deps
 * @returns {Promise<{ state: "open" | "closed" | "not-installed" | "unknown" }>}
 */
export async function readDeletionFence({ api, token }) {
  const identity = token ? { token } : {};
  const answer = await api("/rest/v1/rpc/own_deletion_is_open", { ...identity, method: "POST", body: {} });
  // Without a token `api` sends the publishable key, which is nobody's identity: a true or false
  // would be about no one. What does not exist is the same for every caller.
  if (token && answer.status === 200 && answer.parsed && answer.json === true) return { state: "open" };
  if (token && answer.status === 200 && answer.parsed && answer.json === false) return { state: "closed" };
  if (!isMissing(answer, NO_FUNCTION)) return { state: "unknown" };

  const drafts = await api("/rest/v1/athlete_profile_drafts?select=draft_id&limit=1", identity);
  return { state: isMissing(drafts, NO_TABLE) ? "not-installed" : "unknown" };
}
