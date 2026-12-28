/**
 * TEST SUPPORT (B2 Data API contract closure). The HTTP status the Data API answers each error code with, so that stand-in
 * answers in tests are the answers the database really gives. Written out here from the two sources, NOT taken from production
 * code: the M1 SQL (`db/m1/02_private_drafts.sql`: PT409, 42501, 23514, 23505) and PostgREST's error reference (a custom PTxyz
 * -> xyz; 42501 -> 403 for an authenticated request; 23505 -> 409; PGRST301 and PGRST303 -> 401; PGRST202 -> 404; any other
 * SQLSTATE -> 400). Before this, the stand-ins answered every code with 400, which the contract no longer accepts as a refusal.
 */
const DOCUMENTED: ReadonlyMap<string, number> = new Map([
  ["PT409", 409],
  ["42501", 403],
  ["23514", 400],
  ["23505", 409],
  ["PGRST301", 401],
  ["PGRST303", 401],
  ["PGRST202", 404],
]);

/** The documented status for `code`; 400 (PostgREST's default for any other SQLSTATE) when the code is not one of them. */
export const documentedStatus = (code: string | undefined): number => (code === undefined ? 400 : (DOCUMENTED.get(code) ?? 400));
