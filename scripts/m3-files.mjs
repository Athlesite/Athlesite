/** Which SQL files make the complete local database, in order. For the tests and the local lab. */
import { readFileSync } from "node:fs";
import {
  BASE_SQL, CLEANUP_SQL, DESIGN_SQL, END_INSTALL, INVITATION_SQL, M1_SQL, PROJECT_STATE_SQL, PUBLISHING_SQL, STATUS_SQL,
} from "./m1-drafts-suite.mjs";

export const M3_FILE = readFileSync("db/m3/01_published_page.sql", "utf8");
export const M3_LABEL = "m3-public-design";
/** Every M1 file, with the first installation ended. */
export const M1_COMPLETE = [...BASE_SQL, M1_SQL, PUBLISHING_SQL, INVITATION_SQL, PROJECT_STATE_SQL, DESIGN_SQL, STATUS_SQL, CLEANUP_SQL, END_INSTALL];
/** The way every later migration goes in: a founder opens the cutover, the file asks for it, a founder ends it. */
export const M3_SQL = [
  `do $$ begin perform private.start_cutover('${M3_LABEL}'); end $$;`, M3_FILE,
  `do $$ begin perform private.clear_cutover('${M3_LABEL}'); end $$;`,
];
