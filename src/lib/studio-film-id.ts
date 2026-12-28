/**
 * The id of a film row, and the ways to make and keep one. Pure, with no imports, so the browser can load it.
 * Design: docs/proposals/film-row-identity.md (sections 2.1 and 2.4).
 *
 * Every film row carries an `id`: a random lowercase UUID version 4 made on the client when the row is created. It is
 * the only thing that ties a row to its last confirmed saved state (see studio-film-rows.ts). The generator is
 * injected so tests are deterministic. A draft does not store ids (yet), so they never leave the Studio.
 */

/** A random (version 4) UUID in its lowercase canonical form. */
export const FILM_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const isFilmId = (value: unknown): value is string => typeof value === "string" && FILM_ID_PATTERN.test(value);

export type IdGenerator = () => string;

/** The real generator: `crypto.randomUUID`, or random bytes set to version 4 where that is missing. */
export function randomFilmId(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID().toLowerCase();
  if (typeof c?.getRandomValues !== "function") throw new Error("no secure random source for film row ids");
  const bytes = c.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const isRow = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** An id that is well formed and not in `taken`. A generator that cannot produce one is a bug, not something to loop on. */
export function freshFilmId(taken: ReadonlySet<string>, generate: IdGenerator): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = generate();
    if (!isFilmId(id)) throw new Error("the id generator returned something that is not a lowercase version 4 UUID");
    if (!taken.has(id)) return id;
  }
  throw new Error("the id generator kept returning ids that are already used");
}

/**
 * Gives every row an id. A row keeps its id when it is well formed and NOBODY ELSE uses it. A row with none, a
 * malformed one, or one that is shared (even by the original: which of two rows is "the" original cannot be known) gets
 * a new id, in row order. So an older list (no ids) comes out the same way every time for the same generator, and a
 * list that is already right comes back untouched.
 *
 * `reserved` are ids that must not be handed out again, such as those of rows deleted a moment ago (undo can bring
 * them back) or already saved. Every id in the list, kept or replaced, is also retired.
 */
export function withFilmIds(rows: unknown[], generate: IdGenerator, reserved: ReadonlySet<string> = new Set()): { rows: unknown[]; changed: boolean } {
  const uses = new Map<string, number>();
  for (const row of rows) if (isRow(row) && isFilmId(row.id)) uses.set(row.id, (uses.get(row.id) ?? 0) + 1);
  const keepers = rows.map((row) => isRow(row) && isFilmId(row.id) && uses.get(row.id) === 1);
  if (rows.every((row, i) => !isRow(row) || keepers[i])) return { rows, changed: false };
  const taken = new Set<string>([...reserved, ...uses.keys()]);
  const next = rows.map((row, i) => {
    if (!isRow(row) || keepers[i]) return row;
    const id = freshFilmId(taken, generate);
    taken.add(id);
    return { ...row, id };
  });
  return { rows: next, changed: true };
}

/**
 * A version 4 shaped id made from text, the same text always giving the same id. Used only to give an older row
 * (one with no id yet) the same id every time it is opened. Not secret and not for security: ids are bookkeeping.
 */
export function idFromText(text: string): string {
  const words: number[] = [];
  for (let seed = 0; seed < 4; seed += 1) {
    let h1 = 0xdeadbeef ^ (seed * 0x9e3779b1);
    let h2 = 0x41c6ce57 ^ (seed * 0x85ebca6b);
    for (let i = 0; i < text.length; i += 1) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    words.push((h1 ^ h2) >>> 0);
  }
  const hex = words.map((w) => w.toString(16).padStart(8, "0")).join("");
  const variant = "89ab"[parseInt(hex[16], 16) & 3];
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** A generator for older rows: the same list and owner always give the same sequence of ids. */
export function legacyIdGenerator(owner: string | null, rows: unknown): IdGenerator {
  const basis = `${owner ?? ""}|${JSON.stringify(rows)}`;
  let n = 0;
  return () => idFromText(`${basis}|${n++}`);
}

/** A new, empty row. `taken` are the ids already in the list. */
export function newFilmRow(taken: Iterable<unknown>, generate: IdGenerator): Record<string, unknown> {
  const used = new Set<string>();
  for (const id of taken) if (isFilmId(id)) used.add(id);
  return { id: freshFilmId(used, generate), label: "", url: "" };
}
