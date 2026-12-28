/**
 * The Studio shell's render request: a profile in, one sandbox-ready page out. The route file decides who may ask first:
 * the lab's calls `assertDevelopment()` and checks the host, the app's checks the pilot switch, the origin and the sign-in.
 *
 * Body: the profile as JSON text. Options are in the query string and checked against fixed
 * lists. The body is read with a byte limit and parsed through `parseStudioProfileText`, so a
 * request cannot make the server read, parse or render more than the limits allow. Answers are
 * JSON: `{ srcDoc, changes }` or `{ error }` with a fixed reason, never an echo of the input.
 */

import { RAW_LIMITS, parseStudioProfileText, readBoundedText, type RawRefusal } from "@/lib/studio-render/raw-input";
import { normalizeStudioProfile, publicStudioView, renderStudioPage } from "@/lib/studio-render/index";
import { LAB_MOUNT, isValidOrigin, toPreviewDocument, type PageMount } from "@/lib/studio-render/preview-document";

export type RenderQuery = {
  view: "edit" | "visitor";
  opening: boolean;
  fonts: "fallback" | "google";
};

export function parseRenderQuery(params: URLSearchParams): RenderQuery {
  return {
    view: params.get("view") === "visitor" ? "visitor" : "edit",
    opening: params.get("opening") === "on",
    fonts: params.get("fonts") === "google" ? "google" : "fallback",
  };
}

const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function answer(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

const STATUS: Record<RawRefusal | "unreadable", number> = {
  "not-text": 400, "not-json": 400, "wrong-shape": 400, "too-deep": 413, "too-large": 413, "too-complex": 413, unreadable: 400,
};

/**
 * `now` is the clock for the "Updated December 2026" footer line, which Willy's visitor preview shows (design-v1.3):
 * it is today's date, not a published date. No page here has been published, and nothing stores a publish date
 * (that needs a public field, a founder decision). The edit view shows no date.
 */
export async function handleRender(request: Request, origin: string, now: () => number = Date.now, mount: PageMount = LAB_MOUNT): Promise<Response> {
  if (request.method !== "POST") return answer({ error: "method" }, 405);
  if (!isValidOrigin(origin)) return answer({ error: "origin" }, 400);
  const query = parseRenderQuery(new URL(request.url).searchParams);
  const read = await readBoundedText(request, RAW_LIMITS.bytes);
  if (!read.ok) return answer({ error: read.reason }, read.reason === "too-large" ? 413 : 400);
  const parsed = parseStudioProfileText(read.text);
  if (!parsed.ok) return answer({ error: parsed.reason }, STATUS[parsed.reason]);
  try {
    let profile = normalizeStudioProfile(parsed.profile);
    if (query.view === "visitor") profile = publicStudioView(profile, "adult");
    const html = renderStudioPage(profile, {
      base: origin + mount,
      intro: query.opening ? "always" : "never",
      prompts: query.view === "edit",
      ...(query.view === "visitor" ? { updated: now() } : {}),
    });
    const srcDoc = toPreviewDocument(html, {
      origin,
      fonts: query.fonts,
      mount,
      studio: { edit: query.view === "edit" },
    });
    return answer({ srcDoc, changes: parsed.changes.length });
  } catch {
    return answer({ error: "render" }, 500);
  }
}
