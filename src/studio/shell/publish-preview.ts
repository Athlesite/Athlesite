/**
 * "What visitors will see": the review a Publish dialog shows (design-v1.4 `publish.js` `whatShows`, Astra B02, B10, B11).
 * Nothing is published or stored by this code.
 *
 * A value is listed as something a visitor sees only if it makes a DIFFERENCE to the real visitor page: the page is built
 * once as it would be, and once more for each fact with that fact taken out; if the two pages are the same, the fact is not
 * on the page. So a number in a bio or a film title can never pass for a height, and a fact a look leaves out is never
 * promised. Hidden Details takes height and weight off every page (design-v1.12). The pages come from the same local render the "View as visitor"
 * preview uses (constrained, projected, look-specific), and only the PUBLIC view is ever sent for them. Film links are counted
 * from the Film section's own anchors, one row per anchor. What the athlete hid, what stays private, and rows with no working
 * link come from the profile, never matched to anything by title.
 */

import { LIMITS, cleanText } from "@/lib/studio-render/constrain";
import {
  fullNameOf, heightLabelOf, highlightHref, placeOf, publicViewOf, sportLabelOf, sportUsesNumber, visibleSectionsOf, type Profile,
} from "@/lib/studio-render/sections";

export type PublishPreview = {
  /** True once the visitor page was built and read. Without it nothing is claimed as seen. */
  checked: boolean;
  /** Real values a visitor sees, as short phrases, each one proven to change the visitor page. */
  shown: string[];
  /** Public sections the athlete hid on purpose. */
  byYou: string[];
  /** Things that stay private for now, which only the athlete sees. */
  hidden: string[];
  /** Film rows that have a title or a link but do not appear on the visitor page as a link. */
  notWorking: number;
  /** A page cannot go live without a first name (design-v1.4 B04). */
  needsName: boolean;
};

const filled = (value: unknown): boolean => (Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined && String(value).trim() !== "");
const rows = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((r): r is Record<string, unknown> => r !== null && typeof r === "object") : []);

/** The profile as the renderer keeps it: only the first rows of the film list reach a page (before any are dropped as unplayable). */
export function capFilm(profile: Profile): Profile {
  const copy = structuredClone(profile);
  const rowsIn = copy.data.highlightLinks;
  if (Array.isArray(rowsIn)) copy.data.highlightLinks = rowsIn.slice(0, LIMITS.arrays.highlightLinks ?? 8);
  return copy;
}

/** What a person can see on a page: its markup without the hidden print sheet, scripts, styles and meta. Comparable as text. */
export function visibleMarkup(root: ParentNode): string {
  const copy = (root as unknown as Node).cloneNode(true) as unknown as ParentNode & Node;
  copy.querySelectorAll(".print-sheet, script, style, noscript, template, meta, link, title").forEach((n) => n.remove());
  const el = ("documentElement" in copy ? (copy as Document).documentElement : copy) as Node;
  return "innerHTML" in el ? String((el as Element).innerHTML) : [...el.childNodes].map((n) => (n as Element).outerHTML ?? n.textContent ?? "").join("");
}

const filmAnchors = (root: ParentNode): string[] => {
  const copy = (root as unknown as Node).cloneNode(true) as unknown as ParentNode;
  copy.querySelectorAll(".print-sheet, script, style, noscript, template").forEach((n) => n.remove());
  return [...copy.querySelectorAll("#film a[href]")].map((a) => a.getAttribute("href") ?? "");
};

export type ProbeKey = "name" | "sport" | "position" | "class" | "place" | "height" | "weight" | "photo" | "bio";

/** The public view the review asks the local render for (the page as it would be). */
export const reviewBase = (profile: Profile): Profile => publicViewOf(capFilm(profile));

/**
 * One public view per fact the athlete has filled in, with only that fact taken out. Render each one and hand the pages to
 * `publishPreview`: a fact is "seen" when its page differs from the real one.
 */
export function reviewProbes(profile: Profile): { key: ProbeKey; variant: Profile }[] {
  const base = reviewBase(profile);
  const d = base.data;
  const make = (key: ProbeKey, has: boolean, change: (data: Record<string, unknown>) => void) => {
    if (!has) return [];
    const variant = structuredClone(base);
    change(variant.data);
    return [{ key, variant }];
  };
  return [
    ...make("name", filled(d.firstName), (x) => { x.firstName = ""; }),
    ...make("sport", filled(d.sport), (x) => { x.sport = ""; }),
    ...make("position", filled(d.position), (x) => { x.position = ""; }),
    ...make("class", filled(d.classYear), (x) => { x.classYear = ""; }),
    ...make("place", filled(d.city) || filled(d.state), (x) => { x.city = ""; x.state = ""; }),
    ...make("height", filled(d.heightIn), (x) => { x.heightIn = null; }),
    ...make("weight", filled(d.weightLb), (x) => { x.weightLb = null; }),
    ...make("photo", filled(d.heroPhotoUrl), (x) => { x.heroPhotoUrl = ""; }),
    ...make("bio", filled(d.bio), (x) => { x.bio = ""; }),
  ];
}

/**
 * `base` is the visitor page for `reviewBase(profile)`; `variants` are the pages for `reviewProbes(profile)`, by key.
 * With no base nothing is claimed as seen.
 */
export function publishPreview(profile: Profile, base: ParentNode | null, variants: Partial<Record<ProbeKey, ParentNode | null>> = {}): PublishPreview {
  const projected = reviewBase(profile);
  const d = projected.data;
  const src = profile.data;
  const hiddenKeys = Array.isArray(profile.design.hidden) ? (profile.design.hidden as unknown[]) : [];

  const here = base === null ? null : visibleMarkup(base);
  const seen = (key: ProbeKey): boolean => {
    const other = variants[key];
    return here !== null && other !== undefined && other !== null && visibleMarkup(other) !== here;
  };

  // Each Film link on the page answers one row at most; rows beyond the renderer's limit were cut before projecting.
  const unused = base === null ? [] : filmAnchors(base);
  const filmsOnPage = base === null ? 0 : rows(d.highlightLinks).filter((r) => {
    const at = typeof r.url === "string" ? unused.indexOf(highlightHref(r.url)) : -1;
    if (at < 0) return false;
    unused.splice(at, 1);
    return true;
  }).length;

  // Counted as the renderer reads it: with the same hidden characters removed.
  const words = cleanText(String(d.bio ?? "")).trim().split(/\s+/).filter(Boolean).length;
  const sport = sportLabelOf(d.sport);
  const shown = base === null ? [] : [
    seen("name") ? fullNameOf(d) : "",
    [seen("sport") ? sport : "", seen("position") ? String(d.position) : ""].filter(Boolean).join(" · "),
    seen("class") ? `Class of ${String(d.classYear)}` : "",
    seen("place") ? placeOf(projected) : "",
    [seen("height") ? heightLabelOf(d.heightIn) : "", seen("weight") ? `${String(d.weightLb)} lb` : ""].filter(Boolean).join(" · "),
    seen("photo") ? "Your cover photo" : "",
    seen("bio") ? `Your bio (${words} ${words === 1 ? "word" : "words"})` : "",
    filmsOnPage > 0 ? `${filmsOnPage} film ${filmsOnPage === 1 ? "link" : "links"}` : "",
  ].filter((x) => x !== "");

  const byYou = ([["story", "Your bio", filled(src.bio)], ["film", "Film", filled(src.highlightLinks)], ["details", filled(src.heightIn) || filled(src.weightLb) ? "Details (with your height and weight)" : "Details", true]] as [string, string, boolean][])
    .filter(([key, , has]) => has && hiddenKeys.includes(key))
    .map(([, name]) => name);

  // A row with a title or a link that is not a link on the visitor page. If the athlete hid Film, that is said above.
  const withContent = rows(capFilm(profile).data.highlightLinks).filter((r) => filled(r.label) || filled(r.url)).length;
  const notWorking = base === null || hiddenKeys.includes("film") ? 0 : Math.max(0, withContent - filmsOnPage);

  const social = src.social !== null && typeof src.social === "object" ? Object.values(src.social as Record<string, unknown>) : [];
  const hidden = ([
    ["stats", filled(src.stats)], ["results", filled(src.results)], ["milestones", filled(src.milestones)], ["gallery", filled(src.gallery)],
    ["your own section", filled((src.custom as { body?: unknown } | undefined)?.body)], ["contact", filled(src.recruitingContact)],
    ["social links", social.some(filled)], ["recruiting profiles", filled(src.profileLinks)], ["school or team", filled(src.schoolOrTeam)],
    ["number", filled(src.jerseyNumber) && sportUsesNumber(src.sport)], ["tagline", filled(src.tagline)], ["GPA and major", filled(src.gpa) || filled(src.intendedMajor)],
    ["NIL", src.nilOpen === true || filled(src.nilOffers)],
  ] as [string, boolean][]).filter(([, has]) => has).map(([name]) => name);

  return { checked: base !== null, shown, byYou, hidden, notWorking, needsName: !filled(src.firstName) };
}

/**
 * What a visitor would actually get, as one comparable string: the public fields, the presentation that reaches a
 * published page, and the sections it shows (design-v1.4 `A.publicKey`, Astra B10). Hiding, moving or re-laying-out a
 * PRIVATE section changes nothing a visitor sees, so it does not change this key.
 */
export function publicKeyOf(profile: Profile, lookOrder: readonly string[]): string {
  const v = publicViewOf(profile);
  const sections = visibleSectionsOf(v, lookOrder);
  const layout = (typeof v.design.layout === "object" && v.design.layout !== null ? v.design.layout : {}) as Record<string, unknown>;
  const design = { ...v.design, hidden: undefined, order: undefined, layout: { ...layout, stats: "", gallery: "" } };
  return JSON.stringify({ data: v.data, design, sections });
}
