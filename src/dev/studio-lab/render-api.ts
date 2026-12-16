/**
 * The Studio shell's render request: a profile in, one sandbox-ready page out. LOCAL DEVELOPMENT
 * ONLY, NOT SECURITY-APPROVED. The route file calls `assertDevelopment()` and checks the host first.
 *
 * Body: the profile as JSON text. Options are in the query string and checked against fixed
 * lists. The body is read with a byte limit and parsed through `parseStudioProfileText`, so a
 * request cannot make the server read, parse or render more than the limits allow. Answers are
 * JSON: `{ srcDoc, changes }` or `{ error }` with a fixed reason, never an echo of the input.
 */

import { RAW_LIMITS, parseStudioProfileText, readBoundedText, type RawRefusal } from "@/lib/studio-render/raw-input";
import { normalizeStudioProfile, publicStudioView, renderStudioPage } from "@/lib/studio-render/index";
import { isValidOrigin, toPreviewDocument } from "@/lib/studio-render/preview-document";

export type RenderQuery = {
  view: "edit" | "visitor";
  opening: boolean;
  fonts: "fallback" | "google";
  scrollY: number;
};

export function parseRenderQuery(params: URLSearchParams): RenderQuery {
  const y = Number(params.get("y"));
  return {
    view: params.get("view") === "visitor" ? "visitor" : "edit",
    opening: params.get("opening") === "on",
    fonts: params.get("fonts") === "google" ? "google" : "fallback",
    scrollY: Number.isFinite(y) ? Math.min(Math.max(Math.round(y), 0), 1_000_000) : 0,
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

export async function handleRender(request: Request, origin: string): Promise<Response> {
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
      base: origin + "/studio-lab/",
      intro: query.opening ? "always" : "never",
      prompts: query.view === "edit",
    });
    const srcDoc = toPreviewDocument(html, {
      origin,
      fonts: query.fonts,
      studio: { edit: query.view === "edit", scrollY: query.scrollY },
    });
    return answer({ srcDoc, changes: parsed.changes.length });
  } catch {
    return answer({ error: "render" }, 500);
  }
}
