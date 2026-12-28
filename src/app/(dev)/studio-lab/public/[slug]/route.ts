import { assertDevelopment } from "@/dev/studio-lab/dev-guard";
import { isLocalHost } from "@/dev/studio-lab/handlers";

/** What a visitor gets for an athlete published in the LOCAL lab. Development only, this computer only.
 *  The lab's code is imported inside a block that a production build removes, as in ../../studio/page.tsx. */
export async function GET(request: Request, ctx: { params: Promise<{ slug: string }> }): Promise<Response> {
  assertDevelopment();
  if (process.env.NODE_ENV !== "production") {
    const host = request.headers.get("host");
    if (!isLocalHost(host)) return new Response("Not found", { status: 404 });
    const [{ resolveLabConfig }, { readLabSettings }, { publicPage, visitorReader }] = await Promise.all([
      import("@/dev/studio-lab/local/config"),
      import("@/dev/studio-lab/local/settings-file"),
      import("@/studio/public-page"),
    ]);
    const config = resolveLabConfig({ settings: readLabSettings(), env: process.env });
    if (!config.ok) return new Response("Not found", { status: 404 });
    const { slug } = await ctx.params;
    const fonts = new URL(request.url).searchParams.get("fonts") === "google" ? "google" : "fallback";
    return publicPage(slug, "http://" + host, visitorReader(config.url, config.key), fonts);
  }
  return new Response("Not found", { status: 404 });
}
