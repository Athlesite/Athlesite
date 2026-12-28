/**
 * Willy's five athlete website looks, as a pure renderer.
 *
 * NOT SECURITY-APPROVED. Used by the Studio's preview, the public athlete page (both behind studio-pilot.ts) and the development-only preview
 * (`/studio-lab`) with fictional athletes only.
 *
 * `renderStudioPage(profile, options)` returns one complete HTML document, exactly as the approved
 * design's own renderer does. It has no DOM, no storage and no network use, and the same input gives the
 * same output. The code underneath (`./ported/`) is the approved code, ported mechanically and checked
 * against the reference renderer for every example and look (see `render.test.ts`).
 *
 * What this does NOT do, on purpose: it does not make a page safe to show. The renderer escapes the
 * text it prints and refuses addresses that are not web links, but a page a visitor opens must also be
 * constrained (`constrain.ts`) and framed safely (`preview-document.ts`). Rendering real athlete data
 * waits for an independent review of that whole path.
 */

import { install as installCard } from "@/lib/studio-render/ported/card";
import { install as installColor } from "@/lib/studio-render/ported/color";
import { install as installHighlightUrl } from "@/lib/studio-render/ported/highlight-url";
import { install as installCinematic } from "@/lib/studio-render/ported/look-cinematic";
import { install as installEditorial } from "@/lib/studio-render/ported/look-editorial";
import { install as installHighlight } from "@/lib/studio-render/ported/look-highlight";
import { install as installPortrait } from "@/lib/studio-render/ported/look-portrait";
import { install as installProspect } from "@/lib/studio-render/ported/look-prospect";
import { install as installProfile } from "@/lib/studio-render/ported/profile";
import { install as installPublicView } from "@/lib/studio-render/ported/public-view";
import { install as installQr } from "@/lib/studio-render/ported/qr";
import { install as installRender } from "@/lib/studio-render/ported/render";
import { install as installSports } from "@/lib/studio-render/ported/sports";

/** A Studio profile: who the athlete is (`data`) and how the page looks (`design`). */
export type StudioPageProfile = { data: Record<string, unknown>; design: Record<string, unknown> };

export const LOOK_IDS = ["cinematic", "editorial", "highlight", "portrait", "prospect"] as const;
export type LookId = (typeof LOOK_IDS)[number];

export type RenderOptions = {
  /** A base address for the page's relative links (stylesheets, script, images). */
  base?: string;
  /**
   * The opening animation: `session` (once per visit), `always`, or `never`.
   * The design's default is `session`.
   */
  intro?: "session" | "always" | "never";
  /** The editor's click-to-fill prompts for empty sections. Never for a published page. */
  prompts?: boolean;
  /** A time (ms since 1970) shown as "Updated Month Year" in the footer and on the coach sheet. Nothing when absent. */
  updated?: number;
};

type LegacyLook = { id: string; name: string; line?: string };

type Legacy = {
  renderSite(profile: StudioPageProfile, options?: RenderOptions): string;
  normalizeProfile(input: unknown): StudioPageProfile;
  createEmptyProfile(): StudioPageProfile;
  publicView(profile: StudioPageProfile, mode?: "adult" | "minor"): StudioPageProfile;
  LOOKS: Record<string, LegacyLook>;
  renderCard(profile: StudioPageProfile, options?: { look?: string }): string;
  cardFonts(profile: StudioPageProfile, options?: { look?: string }): string;
  fitCards(root?: ParentNode): void;
  CARD_LOOKS: string[];
};

let renderer: Legacy | null = null;

/** The approved renderer, installed once. Nothing global is touched. */
function legacy(): Legacy {
  if (!renderer) {
    const registry: Record<string, unknown> = {};
    // The order the approved pages load them in (site.html, studio.html): the film-link rule before the
    // renderer that uses it, the QR encoder after it.
    for (const install of [
      installSports, installProfile, installColor, installHighlightUrl, installRender, installQr,
      installCinematic, installEditorial, installHighlight, installPortrait, installProspect,
      installPublicView, installCard,
    ]) {
      install(registry);
    }
    renderer = registry as unknown as Legacy;
  }
  return renderer;
}

/** One complete HTML document for the athlete's page, as the approved renderer makes it. */
export function renderStudioPage(profile: StudioPageProfile, options: RenderOptions = {}): string {
  return legacy().renderSite(profile, options);
}

/** A profile with every field present and every value in range, as the approved loader makes it. */
export function normalizeStudioProfile(input: unknown): StudioPageProfile {
  return legacy().normalizeProfile(input);
}

/** What a published page may show today: the product's public fields and the design. */
export function publicStudioView(profile: StudioPageProfile, mode: "adult" | "minor" = "adult"): StudioPageProfile {
  return legacy().publicView(profile, mode);
}

/**
 * A cover card: a portrait thumbnail of the athlete's page (about 3:4), in the approved design's own markup. Sizes are in cqw, so the
 * host only gives it a width and a height. The styles are `./ported/card.css` (not loaded by any page yet).
 *
 * THE PRIVACY RULE: a card made from the whole profile shows the jersey number, the school and the headline, none of which a visitor
 * sees. A card the athlete's page stands for (the dock's thumbnail, a cover tile) is `renderPublicStudioCard`, which draws the public
 * projection only. `renderStudioCard` is for a card of a page that is already public data (the fictional examples), and for tests.
 */
export function renderStudioCard(profile: StudioPageProfile, options: { look?: LookId } = {}): string {
  return legacy().renderCard(profile, options);
}

/** A card of what a visitor would see: the public projection first, then the card. Nothing private can be in it. */
export function renderPublicStudioCard(profile: StudioPageProfile, options: { look?: LookId } = {}): string {
  return legacy().renderCard(publicStudioView(profile), options);
}

/** The stylesheet address for a card's fonts (load it once), for the same profile and look as the card. */
export function studioCardFonts(profile: StudioPageProfile, options: { look?: LookId } = {}): string {
  return legacy().cardFonts(profile, options);
}

/** After fonts load: shrinks any name line that still overflows its card. Needs a browser (it measures layout). */
export function fitStudioCards(root: ParentNode): void {
  legacy().fitCards(root);
}

export function lookName(id: LookId): string {
  return legacy().LOOKS[id]?.name ?? id;
}

export function lookLine(id: LookId): string {
  return legacy().LOOKS[id]?.line ?? "";
}

export function isLookId(value: unknown): value is LookId {
  return typeof value === "string" && (LOOK_IDS as readonly string[]).includes(value);
}

/** The example as the approved design saves it, switched to another look with its own defaults. */
export function withLook(profile: StudioPageProfile, look: LookId): StudioPageProfile {
  const copy = structuredClone(profile);
  const layout = (copy.design.layout ?? {}) as Record<string, unknown>;
  copy.design = { ...copy.design, look, palette: "", type: "", layout: { ...layout, cover: "" } };
  return copy;
}

/** What the Studio panel needs to know about a look. Plain data, safe to hand to the browser. */
export type LookCatalogEntry = {
  id: LookId;
  name: string;
  line: string;
  order: string[];
  filmLayout: string;
  palettes: { id: string; label: string; dark: boolean; bg: string; ink: string; accent: string }[];
  types: { id: string; label: string; note: string }[];
  /** `shade`: this cover puts words over the photo, so darkening the photo means something. */
  /** `mirror`: when swapping sides does something: always, only with the athlete left of the photo, or never (""). */
  covers: { id: string; label: string; shade: boolean; mirror: "always" | "subject-left" | "" }[];
};

export function lookCatalog(): LookCatalogEntry[] {
  const looks = legacy().LOOKS as unknown as Record<string, Record<string, unknown>>;
  const text = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);
  return LOOK_IDS.map((id) => {
    const look = looks[id] ?? {};
    const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? (value as Record<string, unknown>[]) : []);
    return {
      id,
      name: text(look.name, id),
      line: text(look.line),
      order: Array.isArray(look.order) ? (look.order as unknown[]).filter((k): k is string => typeof k === "string") : [],
      filmLayout: text(look.filmLayout),
      palettes: list(look.palettes).map((p) => ({
        id: text(p.id), label: text(p.label), dark: p.dark === true, bg: text(p.bg), ink: text(p.ink), accent: text(p.accent),
      })),
      types: list(look.types).map((t) => ({ id: text(t.id), label: text(t.label), note: text(t.note) })),
      covers: list(look.covers).map((c) => ({ id: text(c.id), label: text(c.label), shade: c.shade === true, mirror: c.mirror === "always" || c.mirror === "subject-left" ? c.mirror : "" })),
    };
  });
}
