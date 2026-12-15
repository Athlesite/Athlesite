/**
 * Willy's five athlete website looks, as a pure renderer.
 *
 * NOT CONNECTED to any real route, athlete or database. Used by the development-only preview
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

import { install as installColor } from "@/lib/studio-render/ported/color";
import { install as installCinematic } from "@/lib/studio-render/ported/look-cinematic";
import { install as installEditorial } from "@/lib/studio-render/ported/look-editorial";
import { install as installHighlight } from "@/lib/studio-render/ported/look-highlight";
import { install as installPortrait } from "@/lib/studio-render/ported/look-portrait";
import { install as installProspect } from "@/lib/studio-render/ported/look-prospect";
import { install as installProfile } from "@/lib/studio-render/ported/profile";
import { install as installPublicView } from "@/lib/studio-render/ported/public-view";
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
};

type LegacyLook = { id: string; name: string; line?: string };

type Legacy = {
  renderSite(profile: StudioPageProfile, options?: RenderOptions): string;
  normalizeProfile(input: unknown): StudioPageProfile;
  createEmptyProfile(): StudioPageProfile;
  publicView(profile: StudioPageProfile, mode?: "adult" | "minor"): StudioPageProfile;
  LOOKS: Record<string, LegacyLook>;
};

let renderer: Legacy | null = null;

/** The approved renderer, installed once. Nothing global is touched. */
function legacy(): Legacy {
  if (!renderer) {
    const registry: Record<string, unknown> = {};
    // The order the approved Studio loads them in.
    for (const install of [
      installSports, installProfile, installColor, installRender,
      installCinematic, installEditorial, installHighlight, installPortrait, installProspect,
      installPublicView,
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
