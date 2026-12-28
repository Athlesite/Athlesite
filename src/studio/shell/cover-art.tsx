"use client";

/**
 * Cover cards in the tools: the dock's thumbnail, My page's own cover and the five covers in Design.
 * design-v1.10 (`panel.js` syncMe and refreshCovers).
 *
 * THE PRIVACY RULE: every card here is drawn by `renderPublicStudioCard`, which applies the public projection first. A cover
 * never shows the jersey number, the school, the headline or anything else only the athlete sees. A card the renderer cannot
 * draw is an empty cover, never an exception.
 */

import { useEffect, useLayoutEffect, useRef } from "react";

import { chooseLook } from "@/studio/shell/model";
import { fitStudioCards, normalizeStudioProfile, renderPublicStudioCard, studioCardFonts, type StudioPageProfile } from "@/lib/studio-render/index";
import type { LookCatalogEntry } from "@/lib/studio-render/index";
import { photoKey } from "@/studio/shell/photo-preview";
import type { Profile } from "@/lib/studio-render/sections";

/** The public cover as markup, or nothing: a profile the renderer cannot draw leaves the cover empty rather than throwing. */
export function publicCoverHtml(profile: Profile): string {
  try { return renderPublicStudioCard(normalizeStudioProfile(profile) as StudioPageProfile); } catch { return ""; }
}

/**
 * The public cover this athlete would get by choosing `look`: the very change the choice makes (`chooseLook`: its palette,
 * fonts and cover; the athlete's own accent, layouts and photo choice carry over), applied to a copy, then drawn publicly.
 */
export function lookCoverHtml(profile: Profile, look: LookCatalogEntry): string {
  try {
    const copy = structuredClone(profile);
    chooseLook(copy, look);
    return publicCoverHtml(copy);
  } catch { return ""; }
}

/** The stylesheet address of a cover's fonts, or "" (the Studio's own preview-fonts setting decides whether any are requested). */
export function coverFontsHref(profile: Profile, fonts: "fallback" | "google", look?: LookCatalogEntry): string {
  if (fonts !== "google") return "";
  try {
    const copy = structuredClone(profile);
    if (look) chooseLook(copy, look);
    return studioCardFonts(normalizeStudioProfile(copy) as StudioPageProfile);
  } catch { return ""; }
}

/** The parts of a profile a public cover is drawn from: nothing else can change it, so nothing else redraws it. */
export function coverKey(profile: Profile): string {
  const d = profile.data as Record<string, unknown>;
  return JSON.stringify([profile.design, d.firstName, d.lastName, typeof d.heroPhotoUrl === "string" && d.heroPhotoUrl.startsWith("data:") ? photoKey(d.heroPhotoUrl) : d.heroPhotoUrl, d.heroPhotoPositionX, d.heroPhotoPositionY, d.heroPhotoZoom, d.sport, d.position, d.classYear]);
}

/** One cover: the markup from `publicCoverHtml` or `lookCoverHtml`, fitted once the fonts are in, with its fonts if asked. */
export function CoverArt({ html, className, fontsHref }: { html: string; className: string; fontsHref?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !html) return;
    try { fitStudioCards(el); } catch { /* measuring needs a browser */ }
    const ready = (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts?.ready;
    let alive = true;
    void ready?.then(() => { if (alive) { try { fitStudioCards(el); } catch { /* as above */ } } });
    return () => { alive = false; };
  }, [html]);
  useEffect(() => {
    if (!fontsHref || document.querySelector(`link[data-card-fonts="${CSS.escape(fontsHref)}"]`)) return;
    const link = document.createElement("link");
    link.rel = "stylesheet"; link.href = fontsHref; link.dataset.cardFonts = fontsHref;
    document.head.append(link);
  }, [fontsHref]);
  return <span className={className} aria-hidden="true" ref={box} dangerouslySetInnerHTML={{ __html: html }} />;
}
