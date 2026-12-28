import { assertDevelopment } from "@/dev/studio-lab/dev-guard";
import { isLocalHost, serveAsset } from "@/dev/studio-lab/handlers";

export async function GET(request: Request, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  assertDevelopment();
  if (!isLocalHost(request.headers.get("host"))) return new Response("Not found", { status: 404 });
  const { path } = await ctx.params;
  return serveAsset(path);
}
