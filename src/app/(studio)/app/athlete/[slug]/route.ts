import { requestOrigin } from "@/lib/request-origin";
import { studioPilotOn } from "@/lib/studio-pilot";
import { APP_MOUNT } from "@/lib/studio-render/preview-document";
import { getSupabasePublishableKey, getSupabaseUrl, isSupabaseConfigured } from "@/lib/supabase/env";
import { publicPage, visitorReader } from "@/studio/public-page";

/**
 * `/{username}` while the Studio pilot is on (the proxy rewrites it here). It asks as a visitor, whoever is signed in: no cookie is
 * read, so a draft or an unpublished page cannot appear here, not even to its owner.
 */
export async function GET(request: Request, { params }: RouteContext<"/app/athlete/[slug]">): Promise<Response> {
  const origin = requestOrigin(request);
  if (!studioPilotOn() || !isSupabaseConfigured() || origin === null) return new Response("Not found", { status: 404 });
  const { slug } = await params;
  return publicPage(slug, origin, visitorReader(new URL(getSupabaseUrl()).origin, getSupabasePublishableKey()), "google", APP_MOUNT);
}
