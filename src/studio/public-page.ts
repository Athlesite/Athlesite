/**
 * The page a visitor gets for a published athlete. The app serves it at `/{username}` while the Studio pilot is on
 * (`src/app/(studio)/app/athlete/[slug]`), and the lab at its own address.
 *
 * It asks as a visitor, with no session and no token, and draws only what the combined public answer holds (lib/published-page.ts),
 * through the approved renderer. A page that may not be shown and a name nobody has get the same answer.
 */

import { isValidSlugFormat } from "@/lib/athlete-profile";
import { loadPublishedPage, type PageReader } from "@/lib/published-page";
import { normalizeStudioProfile, publicStudioView, renderStudioPage } from "@/lib/studio-render/index";
import { LAB_MOUNT, photoAddress, toPreviewDocument, type PageMount } from "@/lib/studio-render/preview-document";

const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  // A policy inside the page cannot say this: nobody may show an athlete's page inside theirs.
  "Content-Security-Policy": "frame-ancestors 'none'",
};
/** A page of our own words, never anything that was asked for. */
const plain = (status: number, words: string, more = "") =>
  new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${words}</title></head><body style="margin:0;min-height:100vh;display:grid;place-content:center;gap:12px;padding:24px;box-sizing:border-box;text-align:center;font:16px/1.5 system-ui,sans-serif;background:#0b0b0f;color:#fff"><h1 style="margin:0;font-size:24px">${words}</h1>${more ? `<p style="margin:0">${more}</p>` : ""}<p style="margin:0"><a href="/" style="color:inherit">Athlesite home</a></p></body></html>`, { status, headers: { ...HEADERS, "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" } });

export function visitorReader(url: string, key: string, send: typeof fetch = fetch): PageReader {
  const ask = (path: string, body: unknown) =>
    send(url + path, { method: "POST", headers: { apikey: key, "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000) });
  return {
    async read(slug) {
      const response = await ask("/rest/v1/rpc/get_published_page", { profile_slug: slug });
      if (!response.ok) throw new Error("the page could not be read");
      return response.json();
    },
    async signPhoto(path) {
      const response = await ask(`/storage/v1/object/sign/athlete-media-published/${path}`, { expiresIn: 60 });
      if (response.status === 404 || response.status === 400) return null;
      if (!response.ok) throw new Error("the photo could not be signed");
      const { signedURL } = (await response.json()) as { signedURL?: unknown };
      return typeof signedURL === "string" && signedURL.startsWith("/object/sign/") ? url + "/storage/v1" + signedURL : null;
    },
  };
}

export async function publicPage(slug: string, origin: string, reader: PageReader, fonts: "fallback" | "google" = "fallback", mount: PageMount = LAB_MOUNT): Promise<Response> {
  if (!isValidSlugFormat(slug)) return plain(404, "Page not found");
  let found: Awaited<ReturnType<typeof loadPublishedPage>>;
  try {
    found = await loadPublishedPage(reader, slug);
  } catch {
    return plain(503, "This page can’t be shown right now", "Try again in a moment.");
  }
  if (!found) return plain(404, "Page not found");
  const photoUrl = found.photoUrl && photoAddress(found.photoUrl) ? found.photoUrl : null;
  const profile = publicStudioView(normalizeStudioProfile({ data: { ...found.page.data, ...(photoUrl ? { heroPhotoUrl: photoUrl } : {}) }, design: found.page.design }));
  const html = renderStudioPage(profile, { base: origin + mount, intro: "session", prompts: false });
  return new Response(toPreviewDocument(html, { origin, fonts, mount, published: { photoUrl } }), { status: 200, headers: { ...HEADERS, ...(mount === LAB_MOUNT ? { "X-Published-Version": found.page.version } : {}) } });
}
