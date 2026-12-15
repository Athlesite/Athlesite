import { assertDevelopment } from "@/dev/studio-lab/dev-guard";
import { isLocalHost, serveStatic } from "@/dev/studio-lab/handlers";

export async function GET(request: Request, ctx: { params: Promise<{ file: string }> }): Promise<Response> {
  assertDevelopment();
  if (!isLocalHost(request.headers.get("host"))) return new Response("Not found", { status: 404 });
  const { file } = await ctx.params;
  return serveStatic(file);
}
