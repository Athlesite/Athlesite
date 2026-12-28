/**
 * The parts of Willy's profile code that the Studio shell's panel needs in the browser: which
 * sections exist, in what order, and whether each has anything in it.
 *
 * It installs ONLY the approved `sports` and `profile` modules, never a look or the page
 * renderer, so the shell's client code does not carry the renderer. Pages are rendered by the
 * server (`/studio-lab/render`), from the same approved code. Importing this file touches nothing
 * global.
 */

import { install as installHighlightUrl } from "@/lib/studio-render/ported/highlight-url";
import { install as installProfile } from "@/lib/studio-render/ported/profile";
import { install as installPublicView } from "@/lib/studio-render/ported/public-view";
import { install as installSports } from "@/lib/studio-render/ported/sports";

export type Profile = { data: Record<string, unknown>; design: Record<string, unknown> };

type Registry = {
  SECTIONS: Record<string, string>;
  DEFAULT_ORDER: string[];
  SPORTS: Record<string, { label: string; positions?: string[]; number?: boolean; statsTitle?: string; filmTitle?: string }>;
  sportOf(data: Record<string, unknown>): { number?: boolean };
  normalizeProfile(input: unknown): Profile;
  fullOrder(profile: Profile, lookOrder?: string[]): string[];
  sectionHasContent(key: string, data: Record<string, unknown>): boolean;
  location(data: Record<string, unknown>): string;
  fullName(data: Record<string, unknown>): string;
  PRIVATE_SECTIONS: string[];
  isAcceptableHighlightUrl(url: string): boolean;
  highlightUrlProblem(raw: unknown): string;
  linkIn(pasted: string): string;
  highlightHref(raw: unknown): string;
  publicView(profile: unknown, mode?: string): Profile;
  visibleSections(profile: Profile, lookOrder?: string[]): string[];
  heightLabel(inches: unknown): string;
};

let registry: Registry | null = null;
function legacy(): Registry {
  if (!registry) {
    const target: Record<string, unknown> = {};
    installSports(target);
    installProfile(target);
    installHighlightUrl(target);
    installPublicView(target);
    registry = target as unknown as Registry;
  }
  return registry;
}

export const SECTION_LABELS: Record<string, string> = {
  cover: "Cover",
  film: "Film",
  stats: "Stats",
  results: "Results",
  story: "Story",
  custom: "Your section",
  milestones: "Milestones",
  gallery: "Gallery",
  nil: "NIL",
  details: "Details",
};

/** Sections the published page does not show yet (the design's PRIVATE_SECTIONS idea, here as data). */
export function normalizeForEditing(input: unknown): Profile {
  return legacy().normalizeProfile(input);
}

/** Every section, in the order the page uses (the athlete's, or the look's), none left out. */
export function editorOrder(profile: Profile, lookOrder: readonly string[]): string[] {
  const order = legacy().fullOrder(profile, [...lookOrder]).slice();
  for (const key of legacy().DEFAULT_ORDER) if (!order.includes(key)) order.push(key);
  return order;
}

export function sectionHasContent(key: string, profile: Profile): boolean {
  return legacy().sectionHasContent(key, profile.data);
}

/**
 * The film-link rule, from Willy's approved `highlight-url.js` (design-v1.3), ported by the converter and
 * checked against the product's own rule (`src/lib/highlight-url.ts`) in a test, so there is one rule and the
 * Studio's wording sits on top of it. Empty is acceptable (a row still being filled in).
 */
/** Just the link out of a pasted message ("Check out my film! https://…"), or the text as it was. */
export function linkIn(pasted: string): string {
  return legacy().linkIn(pasted);
}

export function highlightUrlProblem(raw: unknown): string {
  return legacy().highlightUrlProblem(raw);
}
export function highlightHref(raw: unknown): string {
  return legacy().highlightHref(raw);
}
export function isAcceptableFilmLink(url: string): boolean {
  return legacy().isAcceptableHighlightUrl(url);
}

/**
 * What a visitor would get: the projection of the profile that a published page is built from (design-v1.4
 * `public-view.js`). Only the public fields; film rows only when they have a link the rule accepts (a title with no
 * link, or a refused link, must never show a play button that goes nowhere); no height or weight while Details is hidden.
 * Never changes the profile.
 */
export function publicViewOf(profile: Profile): Profile {
  return legacy().publicView(profile);
}

/** The sections a page shows for this profile, in order: hidden ones and ones with nothing in them are left out. */
export function visibleSectionsOf(profile: Profile, lookOrder: readonly string[]): string[] {
  return legacy().visibleSections(profile, [...lookOrder]);
}

export function heightLabelOf(inches: unknown): string {
  return legacy().heightLabel(inches);
}

export function fullNameOf(data: Record<string, unknown>): string {
  return legacy().fullName(data);
}

export function sportLabelOf(sport: unknown): string {
  const entry = typeof sport === "string" ? legacy().SPORTS[sport] : undefined;
  return sport && sport !== "other" && entry ? entry.label : "";
}

/** Sections a published page does not show yet: they are built and seen only by the athlete for now. */
export function privateSections(): string[] {
  return [...legacy().PRIVATE_SECTIONS];
}

export function sportChoices(): { id: string; label: string }[] {
  return Object.entries(legacy().SPORTS).map(([id, sport]) => ({ id, label: sport.label }));
}

/** Whether a jersey number means anything in this sport. A number typed for another sport is kept, not shown (design-v1.11). */
export function sportUsesNumber(sport: unknown): boolean {
  return legacy().sportOf({ sport }).number !== false;
}

export function positionsFor(sport: unknown): string[] {
  return typeof sport === "string" ? (legacy().SPORTS[sport]?.positions ?? []) : [];
}

export function placeOf(profile: Profile): string {
  return legacy().location(profile.data);
}

export function hiddenOf(profile: Profile): string[] {
  const hidden = profile.design.hidden;
  return Array.isArray(hidden) ? hidden.filter((k): k is string => typeof k === "string") : [];
}
