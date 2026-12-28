/**
 * The application's side of the public page read (`public.get_published_page`, db/m3). Used for
 * `/{username}` while the pilot switch is on (studio-pilot.ts), and by the development lab. Pure, apart from the two calls it is given.
 *
 * Fails closed. An answer that is not exactly the shape this file knows is no page at all: another contract number, a
 * column too many or too few, a design the design contract refuses, another athlete's username.
 */

import { parseDesignSettings, type DesignSettings } from "@/lib/design-settings";

export const PUBLISHED_PAGE_CONTRACT = 1;

/** The 18 public columns (I8), and what each must be. */
const text = (value: unknown) => typeof value === "string";
const numberOrNull = (value: unknown) => value === null || (typeof value === "number" && Number.isFinite(value));
const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const links = (value: unknown) =>
  Array.isArray(value) && value.every((item) => isObject(item) && Object.keys(item).sort().join() === "label,url" && text(item.label) && text(item.url));
const COLUMNS: Record<string, (value: unknown) => boolean> = {
  owner_user_id: text, slug: text, first_name: text, last_name: text, sport: text, position: text, class_year: text,
  city: text, state: text, height_in: numberOrNull, weight_lb: numberOrNull, bio: text,
  hero_photo_position_x: finite, hero_photo_position_y: finite, hero_photo_zoom: finite,
  hero_photo_path: (value) => value === null || text(value), highlight_links: links, is_published: (value) => value === true,
};

export type PublishedPage = {
  /** Which publish this is: an opaque id, only ever compared. Its profile, design and photo path all belong to it. */
  version: string;
  /** The Studio's names, ready for the renderer. The photo is not here: `photoPath` must be signed first. */
  data: Record<string, unknown>;
  design: DesignSettings;
  photoPath: string | null;
};

/** A checked answer as a page, or null when it is not one. */
export function readPublishedPageAnswer(answer: unknown, slug: string): PublishedPage | null {
  if (!isObject(answer) || Object.keys(answer).sort().join() !== "contract,design,profile,version") return null;
  if (answer.contract !== PUBLISHED_PAGE_CONTRACT || typeof answer.version !== "string" || answer.version === "") return null;
  const row = answer.profile;
  if (!isObject(row) || Object.keys(row).length !== Object.keys(COLUMNS).length) return null;
  if (!Object.entries(COLUMNS).every(([name, ok]) => Object.hasOwn(row, name) && ok(row[name]))) return null;
  if (row.slug !== slug) return null;
  const design = parseDesignSettings(answer.design);
  if (!design.ok) return null;
  return {
    version: answer.version,
    data: {
      slug: row.slug, firstName: row.first_name, lastName: row.last_name, sport: row.sport, position: row.position,
      classYear: row.class_year, city: row.city, state: row.state, heightIn: row.height_in, weightLb: row.weight_lb, bio: row.bio,
      heroPhotoPositionX: row.hero_photo_position_x, heroPhotoPositionY: row.hero_photo_position_y, heroPhotoZoom: row.hero_photo_zoom,
      highlightLinks: row.highlight_links,
    },
    design: design.value,
    photoPath: row.hero_photo_path as string | null,
  };
}

export type PageReader = {
  /** One call of `get_published_page`. Throws when it could not be asked. */
  read(slug: string): Promise<unknown>;
  /** A link to exactly this published photo, or null when it may not be shown (any more). */
  signPhoto(path: string): Promise<string | null>;
};

/**
 * The page with a link to ITS photo. The link is a second call, so the athlete may publish again or take the page down
 * between the two: the photo is then refused, and the page is read again. If the same version still has no photo, it is
 * shown without one: never with another version's.
 */
export async function loadPublishedPage(reader: PageReader, slug: string): Promise<{ page: PublishedPage; photoUrl: string | null } | null> {
  let last: PublishedPage | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const page = readPublishedPageAnswer(await reader.read(slug), slug);
    if (page === null) return null;
    if (page.photoPath === null) return { page, photoUrl: null };
    const photoUrl = await reader.signPhoto(page.photoPath);
    if (photoUrl !== null) return { page, photoUrl };
    if (last !== null && last.version === page.version) return { page, photoUrl: null };
    last = page;
  }
  return null;
}
