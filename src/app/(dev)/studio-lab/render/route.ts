import { assertDevelopment } from "@/dev/studio-lab/dev-guard";
import { isLocalHost } from "@/dev/studio-lab/handlers";
import { handleRender } from "@/dev/studio-lab/render-api";

export async function POST(request: Request): Promise<Response> {
  assertDevelopment();
  const host = request.headers.get("host");
  if (!isLocalHost(host)) return new Response("Not found", { status: 404 });
  // A page may only ask for itself: cross-site posts are refused.
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== "http://" + host) return new Response("Not found", { status: 404 });
  return handleRender(request, "http://" + host);
}
