/**
 * Gets a chosen photo ready for the private draft folder: drawn again in the browser, so the camera's hidden details (the place it was
 * taken, above all) never leave the device. The words are design-v1.13's.
 */

import { stripImageMetadata, type ProcessedImage } from "@/lib/image-processing";
import type { PhotoPreparer } from "@/studio/draft-photos";

export const notAPhoto = (name: string) => `“${name}” isn’t a photo. Pick a JPG or PNG.`;
export const cannotOpen = (name: string) => `Couldn’t open “${name}”. Try a JPG or PNG (iPhone photos: Settings › Camera › Formats › Most Compatible).`;

export const photoPreparer = (strip: (file: File) => Promise<ProcessedImage> = stripImageMetadata): PhotoPreparer => async (file) => {
  if (!file.type.startsWith("image/")) return { ok: false, message: notAPhoto(file.name) };
  const made = await strip(file);
  return made.ok ? { ok: true, file: made.file } : { ok: false, message: cannotOpen(file.name) };
};
