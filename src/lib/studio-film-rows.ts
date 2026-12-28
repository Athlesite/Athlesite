/**
 * What a save may take of the film list, matched to the last confirmed stored list BY ROW ID, never by title or
 * position.
 * Design: docs/proposals/film-row-identity.md (section 2.5). The id itself: studio-film-id.ts.
 *
 * The draft contract is NOT changed by this file: a draft still stores `{label, url}` only, so ids never leave the
 * Studio yet (see `filmLinksForDraft` in studio-draft-mapping.ts). Storing them is a separate, reviewed SQL task.
 */

import { highlightUrlProblem } from "@/lib/studio-render/sections";
import { isFilmId } from "@/lib/studio-film-id";

const isRow = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

export type LinkClass =
  /** Nothing typed (or only spaces): an empty slot, or a link cleared on purpose. It is a value, and it saves. */
  | "empty"
  /** Passes the product's rule. */
  | "valid"
  /** Text the rule refuses, or something that is not text at all. Never saved. */
  | "refused";

export function classifyLink(url: unknown): LinkClass {
  if (url === undefined) return "empty";
  if (typeof url !== "string") return "refused";
  if (highlightUrlProblem(url) !== "") return "refused";
  return url.trim() === "" ? "empty" : "valid";
}

/**
 * The rows whose id can be trusted to name exactly one row: well formed, and used once in the list.
 * A repeat is nobody's identity, so it names no row.
 */
function trustedById(rows: unknown): Map<string, Record<string, unknown>> {
  const found = new Map<string, Record<string, unknown>>();
  const repeated = new Set<string>();
  if (!Array.isArray(rows)) return found;
  for (const row of rows) {
    if (!isRow(row) || !isFilmId(row.id)) continue;
    if (found.has(row.id)) repeated.add(row.id);
    else found.set(row.id, row);
  }
  for (const id of repeated) found.delete(id);
  return found;
}

export type FilmProjection = {
  /** The list as a save may take it: the same rows in the same order, with a refused link held back. */
  rows: unknown[];
  /** Rows (by position now) whose link is not saved because it is refused. */
  refused: number[];
};

/**
 * What a save may take of the film list, given the list as it stands on screen and the last CONFIRMED stored list.
 *
 *   empty    -> saved as empty (a deliberate clear replaces the stored link)
 *   valid    -> saved as typed
 *   refused  -> the link last confirmed for this row's id, if that was valid; otherwise empty. The row's other
 *               fields (title, poster, focus point) are saved as they are.
 *
 * The stored row is found by id only, and only when that id names exactly one row on each side. A row without a
 * usable id is a new row: it never takes anybody else's link. Nothing is ever matched by title or position.
 * The input is not changed.
 */
export function projectFilm(rows: unknown, stored: unknown): FilmProjection {
  if (!Array.isArray(rows)) return { rows: [], refused: [] };
  const mine = trustedById(rows);
  const before = trustedById(stored);
  const refused: number[] = [];
  const out = rows.map((row, i) => {
    if (!isRow(row)) return row;
    const copy: Record<string, unknown> = { ...row };
    if (classifyLink(copy.url) !== "refused") {
      if (copy.url === undefined) delete copy.url;
      return copy;
    }
    refused.push(i);
    const own = isFilmId(row.id) && mine.get(row.id) === row ? before.get(row.id) : undefined;
    copy.url = own !== undefined && classifyLink(own.url) === "valid" ? own.url : "";
    return copy;
  });
  return { rows: out, refused };
}
