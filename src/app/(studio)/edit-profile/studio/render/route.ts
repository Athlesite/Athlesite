import { requestOrigin } from "@/lib/request-origin";
import { studioPilotOn } from "@/lib/studio-pilot";
import { directTokenCheck } from "@/lib/token-check";
import { APP_MOUNT } from "@/lib/studio-render/preview-document";
import { handleRender } from "@/studio/render-api";

/** An Auth server that does not answer in this time is "unavailable": the preview says so and can be asked again. */
const AUTH_LIMIT_MS = 8_000;
const timed: typeof fetch = (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(AUTH_LIMIT_MS) });

const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Draws the page the signed-in athlete sent: what the Studio's preview shows. It reads and stores nothing. The browser sends its own
 * token (never the cookie alone), so another site cannot ask, and the session is only checked here, never renewed.
 */
export async function POST(request: Request): Promise<Response> {
  if (!studioPilotOn()) return refuse(404, "not-found");
  const origin = requestOrigin(request);
  if (origin === null) return refuse(400, "origin");
  const from = request.headers.get("origin");
  if (from !== null && from !== origin) return refuse(403, "origin");
  const token = /^Bearer ([A-Za-z0-9._~+/=-]{1,8192})$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return refuse(401, "signed-out");
  const who = await directTokenCheck(timed).check(token);
  if (who.kind === "unavailable" || who.kind === "untrusted") return refuse(503, "unavailable");
  if (who.kind !== "authenticated") return refuse(401, "signed-out");
  return handleRender(request, origin, undefined, APP_MOUNT);
}
