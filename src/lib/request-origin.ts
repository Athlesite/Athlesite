/**
 * The address a request was made to, as `https://host`, for pages that must name their own files by full address. Null when the
 * request does not say one plainly: such a request gets no page. Never used to decide who may do what.
 */

const HOST = /^[a-z0-9.-]+(:\d{1,5})?$/i;

export function requestOrigin(request: Request): string | null {
  const host = request.headers.get("host") ?? "";
  if (!HOST.test(host) || host.includes("..")) return null;
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0].trim();
  const scheme = forwarded === "https" || forwarded === "http" ? forwarded : new URL(request.url).protocol.slice(0, -1);
  return scheme === "https" || scheme === "http" ? `${scheme}://${host}` : null;
}
