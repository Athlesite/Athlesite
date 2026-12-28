/**
 * The Studio pilot's one switch: `ATHLESITE_STUDIO_PILOT`, read on the server, on every request.
 *
 * OFF unless it is exactly "on". Off, the app behaves as it did before the Studio: the earlier editor, onboarding and public pages,
 * and none of the Studio's addresses answer. On, `/edit-profile/studio` is the editor, and `/{username}` is drawn from the combined
 * public read. It must stay off wherever the database does not have M1, M3 and both photo buckets
 * (docs/proposals/studio-pilot-integration.md). It never switches publishing on: that is not a setting.
 */
export function studioPilotOn(env: Record<string, string | undefined> = process.env): boolean {
  return env.ATHLESITE_STUDIO_PILOT === "on";
}

export const STUDIO_PATH = "/edit-profile/studio";
export const STUDIO_RENDER_PATH = "/edit-profile/studio/render";
/** Where the public page is drawn. Visitors only ever see `/{username}`: the proxy rewrites it to this. */
export const PUBLIC_PAGE_PATH = "/app/athlete/";
