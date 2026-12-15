/**
 * Turns the preview page's address options into a safe, sandbox-ready document.
 * Pure: no request, no files. Every option is checked against a fixed list, so a crafted
 * address cannot choose anything the list does not name.
 */

import { constrainProfile, type ConstrainChange } from "@/lib/studio-render/constrain";
import {
  LOOK_IDS,
  isLookId,
  normalizeStudioProfile,
  publicStudioView,
  renderStudioPage,
  withLook,
  type LookId,
} from "@/lib/studio-render/index";
import type { Examples } from "@/dev/studio-lab/examples";
import { toPreviewDocument } from "@/lib/studio-render/preview-document";

export const DEVICES = {
  desktop: { label: "Desktop", width: 1280, height: 800 },
  phone: { label: "Phone", width: 390, height: 844 },
} as const;
export type DeviceId = keyof typeof DEVICES;

export type LabState = {
  athlete: string;
  /** "own" keeps the look the example was designed with. */
  look: LookId | "own";
  device: DeviceId;
  view: "full" | "public";
  opening: boolean;
  fonts: "fallback" | "google";
};

type Raw = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

export function parseState(raw: Raw, slugs: string[]): LabState {
  const athlete = one(raw.athlete);
  const look = one(raw.look);
  const device = one(raw.device);
  return {
    athlete: athlete && slugs.includes(athlete) ? athlete : slugs[0],
    look: look && isLookId(look) ? look : "own",
    device: device === "phone" ? "phone" : "desktop",
    view: one(raw.view) === "public" ? "public" : "full",
    opening: one(raw.opening) === "on",
    fonts: one(raw.fonts) === "google" ? "google" : "fallback",
  };
}

/** The address for a state, changing only what is named. */
export function hrefFor(state: LabState, change: Partial<LabState> = {}): string {
  const s = { ...state, ...change };
  const q = new URLSearchParams();
  q.set("athlete", s.athlete);
  if (s.look !== "own") q.set("look", s.look);
  if (s.device !== "desktop") q.set("device", s.device);
  if (s.view !== "full") q.set("view", s.view);
  if (s.opening) q.set("opening", "on");
  if (s.fonts !== "fallback") q.set("fonts", s.fonts);
  return "/studio-lab?" + q.toString();
}

export type LabPage = { state: LabState; slugs: string[]; srcDoc: string | null; changes: ConstrainChange[]; rejected: boolean };

export function buildLabPage(raw: Raw, origin: string, examples: Examples): LabPage {
  const slugs = Object.keys(examples);
  const state = parseState(raw, slugs);
  // Bound and clean the raw data first; only then does the renderer's own normalising see it.
  const { value, changes, rejected } = constrainProfile(examples[state.athlete]);
  if (rejected) return { state, slugs, srcDoc: null, changes, rejected };
  let shown = normalizeStudioProfile(value);
  if (state.look !== "own") shown = withLook(shown, state.look);
  if (state.view === "public") shown = publicStudioView(shown, "adult");
  const html = renderStudioPage(shown, { base: origin + "/studio-lab/", intro: state.opening ? "always" : "never" });
  return { state, slugs, srcDoc: toPreviewDocument(html, { origin, fonts: state.fonts }), changes, rejected };
}

export { LOOK_IDS };
