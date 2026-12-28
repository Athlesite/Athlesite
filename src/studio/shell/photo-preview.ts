/**
 * How a private draft photo reaches the Studio's pictures.
 *
 * The page the Studio previews is built on the server from the profile, and shown in a sandboxed frame that cannot load a
 * `blob:` address from this page (tested in a real browser) and whose policy allows `data:` images only. So:
 *   - the profile sent to the page builder never carries the photo, nor its path: it names a stand-in picture inside the
 *     page's own photo folder (which the builder accepts), and
 *   - once the page comes back, THIS page swaps that stand-in for the photo's small preview copy, as a `data:` address.
 * The photo's bytes therefore never go to any server, and nothing about the frame's sandbox or policy changes.
 * The host page's own pictures (the dock, My page, the five covers) are drawn from the same copy.
 */

import type { Profile } from "@/lib/studio-render/sections";

/** A path the page builder accepts (`assets/img/…`), used only as a marker to swap. */
export const PHOTO_PLACEHOLDER = "assets/img/draft-hero.jpg";

const MARKER = /(?:https?:\/\/[^"'()\s<>]*\/)?assets\/img\/draft-hero\.jpg/g;

/** The profile as the page builder gets it: no photo path, and the stand-in picture when a photo is ready (none otherwise). */
export function forRender(profile: Profile, hasPhoto: boolean): Profile {
  const data = { ...(profile.data as Record<string, unknown>) };
  delete data.heroPhotoPath;
  if (hasPhoto) data.heroPhotoUrl = PHOTO_PLACEHOLDER;
  else delete data.heroPhotoUrl;
  return { ...profile, data } as Profile;
}

/** Swaps the stand-in for the preview copy. A function replacement, so nothing in the copy is read as a pattern. */
export function substitutePhoto(srcDoc: string, dataUrl: string): string {
  return srcDoc.replace(MARKER, () => dataUrl);
}

/** The profile with the photo's preview copy as its picture, for the host page's own cards (which draw the public projection). */
export function withPhotoUrl(profile: Profile, url: string | null): Profile {
  const data = { ...(profile.data as Record<string, unknown>) };
  delete data.heroPhotoPath;
  if (url) data.heroPhotoUrl = url;
  else delete data.heroPhotoUrl;
  return { ...profile, data } as Profile;
}

/** A short key for a preview copy: enough to tell one photo from another without hashing 300 KB on every render. */
export function photoKey(url: string | null | undefined): string {
  if (!url) return "";
  let sum = 0;
  for (let i = 0; i < url.length; i += Math.max(1, Math.floor(url.length / 512))) sum = (sum * 31 + url.charCodeAt(i)) | 0;
  return `${url.length}:${sum}`;
}
