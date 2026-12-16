/**
 * File serving for the Studio preview: the approved look styles and script (copied unchanged,
 * checked by a hash manifest) and the example photos (read from the design snapshot, never
 * copied into this repository). Development only; the route files call `assertDevelopment()`
 * before using anything here.
 */

import { readFileSync, realpathSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";

import { isAllowedImagePath } from "@/lib/studio-render/constrain";

export const STATIC_DIR = resolve(process.cwd(), "src/dev/studio-lab/static");
export const DEFAULT_ASSET_ROOT = resolve(process.cwd(), "..", "athlesite-design-ref-v1.3", "design-reference", "studio-v1", "assets");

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
};

function notFoundResponse(): Response {
  return new Response("Not found", { status: 404, headers: HEADERS });
}

/**
 * Whether `real` is a path strictly below `realRoot`. Both must already be canonical (real) paths,
 * so this compares them exactly, case included: no case folding, which could equate two different
 * folders on a case-sensitive Windows directory, and a separator-aware prefix, which refuses a
 * sibling that merely starts with the same text.
 */
export function isInsideRoot(realRoot: string, real: string, separator: string = sep): boolean {
  const prefix = realRoot.endsWith(separator) ? realRoot : realRoot + separator;
  return real.length > prefix.length && real.startsWith(prefix);
}

/**
 * The real path of a regular file that really lives inside `root`, or null. Links and Windows
 * junctions are followed first and the result is checked, so a link cannot lead out of the root.
 */
function realFileInside(root: string, path: string): string | null {
  try {
    const realRoot = realpathSync.native(/*turbopackIgnore: true*/ root);
    const real = realpathSync.native(/*turbopackIgnore: true*/ path);
    if (!isInsideRoot(realRoot, real)) return null;
    return statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

/** The preview answers plain local addresses only. The Host header is not proof of who is asking, so the dev server should also be bound to localhost. */
const LOCAL_HOST = /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/;
export function isLocalHost(host: string | null): boolean {
  return host !== null && LOCAL_HOST.test(host);
}

/** One of the eight approved files, by exact name. Anything else is a 404. */
export function serveStatic(file: string, dir: string = STATIC_DIR): Response {
  if (!Object.prototype.hasOwnProperty.call(STATIC_FILES, file)) return notFoundResponse();
  const real = realFileInside(dir, resolve(/*turbopackIgnore: true*/ dir, file));
  if (!real) return notFoundResponse();
  return new Response(readFileSync(/*turbopackIgnore: true*/ real), { status: 200, headers: { ...HEADERS, "Content-Type": STATIC_FILES[file] } });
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
  const real = realFileInside(base, resolve(/*turbopackIgnore: true*/ base, ...segments));
  if (!real) return notFoundResponse();
  const ext = real.slice(real.lastIndexOf(".") + 1).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(IMAGE_TYPES, ext)) return notFoundResponse();
  const type = IMAGE_TYPES[ext];
  return new Response(readFileSync(/*turbopackIgnore: true*/ real), { status: 200, headers: { ...HEADERS, "Content-Type": type } });
}
