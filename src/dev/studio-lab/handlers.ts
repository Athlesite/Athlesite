/**
 * File serving for the Studio preview: the approved look styles and script (copied unchanged,
 * checked by a hash manifest) and the example photos (read from the design snapshot, never
 * copied into this repository). Development only; the route files call `assertDevelopment()`
 * before using anything here.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";

import { isAllowedImagePath } from "@/lib/studio-render/constrain";

export const STATIC_DIR = resolve(process.cwd(), "src/dev/studio-lab/static");
export const DEFAULT_ASSET_ROOT = resolve(process.cwd(), "..", "athlesite-design-ref", "design-reference", "studio-v1", "assets");

const STATIC_FILES: Record<string, string> = {
  "base.css": "text/css; charset=utf-8",
  "cinematic.css": "text/css; charset=utf-8",
  "editorial.css": "text/css; charset=utf-8",
  "highlight.css": "text/css; charset=utf-8",
  "portrait.css": "text/css; charset=utf-8",
  "prospect.css": "text/css; charset=utf-8",
  "showcase.css": "text/css; charset=utf-8",
  "site.js": "text/javascript; charset=utf-8",
};

const IMAGE_TYPES: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", avif: "image/avif", gif: "image/gif",
};

const HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  // The preview frame has an opaque origin, so its own files count as cross-origin to it.
  "Cross-Origin-Resource-Policy": "cross-origin",
  "Access-Control-Allow-Origin": "*",
};

function notFoundResponse(): Response {
  return new Response("Not found", { status: 404, headers: HEADERS });
}

/** One of the eight approved files, by exact name. Anything else is a 404. */
export function serveStatic(file: string, dir: string = STATIC_DIR): Response {
  if (!Object.prototype.hasOwnProperty.call(STATIC_FILES, file)) return notFoundResponse();
  const path = resolve(/*turbopackIgnore: true*/ dir, file);
  if (!existsSync(path)) return notFoundResponse();
  return new Response(readFileSync(path), { status: 200, headers: { ...HEADERS, "Content-Type": STATIC_FILES[file] } });
}

export function assetRoot(): string {
  // Development-only reads; the file routes answer 404 in production before reaching here.
  return resolve(/*turbopackIgnore: true*/ process.env.STUDIO_LAB_ASSET_ROOT || DEFAULT_ASSET_ROOT);
}

/** A photo under the snapshot's assets folder. Same path rule as the page's own image check. */
export function serveAsset(segments: string[], root: string = assetRoot()): Response {
  const relative = "assets/" + segments.join("/");
  if (!isAllowedImagePath(relative)) return notFoundResponse();
  const base = resolve(/*turbopackIgnore: true*/ root);
  const path = resolve(/*turbopackIgnore: true*/ base, ...segments);
  if (path !== base && !path.startsWith(base + sep)) return notFoundResponse();
  if (!existsSync(path) || !statSync(path).isFile()) return notFoundResponse();
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const type = IMAGE_TYPES[ext];
  if (!type) return notFoundResponse();
  return new Response(readFileSync(path), { status: 200, headers: { ...HEADERS, "Content-Type": type } });
}
