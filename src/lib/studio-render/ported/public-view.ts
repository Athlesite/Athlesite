/* eslint-disable */
// @ts-nocheck
/**
 * PORTED FROM THE APPROVED DESIGN SNAPSHOT. DO NOT EDIT BY HAND.
 *
 *   source : design-reference/studio-v1/src/public-view.js  (design-v1.2, commit 3a1784a)
 *   sha256 : 07857398abd2dc559e7c40decefd4a7bdcc8c7f1be4234aa0f75cdf962ce619e
 *   how    : scripts/studio-lab/port-from-snapshot.mjs (wrapper and window references only)
 *
 * The body is the approved code, unchanged: only the wrapper and the references to `window` differ,
 * so that importing this module does nothing and the code can run on the server. It is not typed
 * inside on purpose (a faithful port first; typing is later work). The typed entry point is
 * ../index.ts. If the snapshot changes, run the script again; the golden tests say whether the
 * output still matches.
 */
type Dict = Record<string, any>;
/*
 * Athlesite — what a published page may show today.
 *
 * A.publicView(profile, 'adult' | 'minor') returns a copy of the profile holding only the fields the
 * product's public read returns (`get_published_profile_by_slug` on main @ ef04553, 18 columns), plus the
 * page's design. Everything else falls back to its empty default, so the page renders exactly as an
 * anonymous visitor would see it. 'minor' applies the approved reduced projection on top: first name +
 * last initial, no city, no height or weight.
 *
 * A review tool and a reference for the port (design-reference/02-VISIBILITY-MATRIX.md): in the product
 * this projection happens on the server before anything renders, never in the browser.
 * Used by site.html?view=public | view=minor.
 */
export function install(A: Dict): void {

  // The 18 public columns, as Studio field names (owner_user_id and is_published aren't page content;
  // hero_photo_path is the Studio's heroPhotoUrl).
  const PUBLIC_FIELDS = ['slug', 'firstName', 'lastName', 'sport', 'position', 'classYear', 'city', 'state',
    'heightIn', 'weightLb', 'bio', 'heroPhotoUrl', 'heroPhotoPositionX', 'heroPhotoPositionY', 'heroPhotoZoom'];

  function publicView(profile, mode = 'adult') {
    const src = A.normalizeProfile(profile), out = A.createEmptyProfile();
    for (const k of PUBLIC_FIELDS) out.data[k] = structuredClone(src.data[k]);
    // Highlight links are public as label + link only; video posters need their own Storage review.
    out.data.highlightLinks = src.data.highlightLinks.map((x) => ({ label: x.label, url: x.url }));
    // The design is a proposed public addition (an allow-listed presentation config), kept so the page
    // keeps its look.
    out.design = structuredClone(src.design);
    // Without thumbnails a film Reel would show the cover photo again for every video, so a published page
    // lists its videos instead. Presentation only: no field is added or removed.
    out.design.layout = Object.assign({}, out.design.layout, { film: 'list' });
    if (mode === 'minor') {
      const last = String(out.data.lastName || '').trim();
      out.data.lastName = last ? last[0].toUpperCase() + '.' : '';
      out.data.city = '';
      out.data.heightIn = null;
      out.data.weightLb = null;
    }
    return A.normalizeProfile(out);
  }

  // Sections built only from fields outside the public list: they never reach a published page today, so
  // the editor marks them "Private" (CFul, 2026-11-10: the Studio supports them now, public later).
  const PRIVATE_SECTIONS = ['stats', 'results', 'custom', 'milestones', 'gallery', 'nil'];

  A.publicView = publicView;
  A.PUBLIC_FIELDS = PUBLIC_FIELDS;
  A.PRIVATE_SECTIONS = PRIVATE_SECTIONS;
}
