import { assertDevelopment } from "@/dev/studio-lab/dev-guard";
import { serveStatic } from "@/dev/studio-lab/handlers";

export async function GET(_request: Request, ctx: { params: Promise<{ file: string }> }): Promise<Response> {
  assertDevelopment();
  const { file } = await ctx.params;
  return serveStatic(file);
}
