import { assertDevelopment } from "@/dev/studio-lab/dev-guard";
import { serveAsset } from "@/dev/studio-lab/handlers";

export async function GET(_request: Request, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  assertDevelopment();
  const { path } = await ctx.params;
  return serveAsset(path);
}
