/*
 * Athlesite — what a published page may show.
 *
 * A.publicView(profile, 'adult' | 'minor') returns a copy of the profile holding only what a visitor may get. Everything
 * else falls back to its empty default, so the page renders exactly as an anonymous visitor would see it.
 *
 * THE RULE (both founders, 2026-12-28, for the 18+ pilot): everything an athlete adds is public, and they can hide any
 * section. Hiding one empties its fields here, in the data itself (A.HIDES in profile.js). Never public:
 *   - how to reach them: the email, phone or link under Contact and under NIL inquiries (a message button comes later);
 *   - photos other than the cover, until every photo gets the checks the cover gets: the Gallery and video pictures.
 * 'minor' keeps the approved reduced projection: first name + last initial, no city, height or weight, and none of what
 * was added on 2026-12-28. Minors get their own rules later.
 *
 * A review tool and a reference for the port (design-reference/02-VISIBILITY-MATRIX.md): in the product this projection
 * happens on the server before anything renders, never in the browser. The product's public read returns less today
 * (18 columns); this is what it has to grow into.
 * Used by the Studio's Preview and Publish, cards, share images, and site.html?view=public | view=minor.
 */
(function () {
  const A = window.Athlesite;

  // What the product's public read returns today, as Studio field names (hero_photo_path is heroPhotoUrl). For a minor
  // this is all there is, less what publicView takes away below.
  const FIRST_FIELDS = ['slug', 'firstName', 'lastName', 'sport', 'position', 'classYear', 'city', 'state',
    'heightIn', 'weightLb', 'bio', 'heroPhotoUrl', 'heroPhotoPositionX', 'heroPhotoPositionY', 'heroPhotoZoom'];
  // Added on 2026-12-28, adults only.
  const ADULT_FIELDS = ['heroPhotoAlt', 'schoolOrTeam', 'jerseyNumber', 'tagline', 'level', 'league', 'academicYear', 'redshirt', 'eligibility',
    'division', 'conference', 'stats', 'results', 'resultsTitle', 'resultColumns', 'milestones', 'custom', 'gpa', 'intendedMajor', 'sportDetails',
    'social', 'recruitingStatus', 'committedTo', 'transferPortal', 'draftEligible', 'nilOpen', 'nilInterests', 'nilOffers', 'nilAudience', 'nilPartners'];
  // highlightLinks and profileLinks are public too, but only the parts copied by hand below.
  const PUBLIC_FIELDS = [...FIRST_FIELDS, ...ADULT_FIELDS, 'highlightLinks', 'profileLinks'];
  /** How to reach them. Never on a page, whatever else changes. */
  const CONTACT_FIELDS = ['recruitingContact', 'recruitingNotes', 'nilContact', 'nilContactRole'];

  /**
   * An answer the page no longer shows isn't public either. Boxes keep what was typed when an athlete changes level,
   * sport, "Committed" or "Open to NIL"; without this, the public data still said "Committed to Ohio State" after they
   * went back to "Not saying" (sweep, 2026-12-28). Rows that show nothing are left out too, so adding an empty one
   * isn't a change to publish.
   */
  function onlyShown(d) {
    const has = (x) => !!String(x == null ? '' : x).trim(), off = (...keys) => { const e = A.createEmptyProfile().data; keys.forEach((k) => { d[k] = e[k]; }); };
    const hs = d.level === 'hs', college = d.level === 'college', cat = A.sportOf(d);
    if (!hs) off('classYear', 'recruitingStatus', 'committedTo');
    if (!college) off('academicYear', 'redshirt', 'eligibility', 'division', 'conference', 'transferPortal', 'draftEligible');
    if (d.level !== 'pro') off('league');
    if (d.recruitingStatus !== 'committed') off('committedTo');
    if (d.recruitingStatus !== 'committed' && d.recruitingStatus !== 'open') off('recruitingStatus');
    if (A.DRAFT_SPORTS && !A.DRAFT_SPORTS.has(d.sport)) off('draftEligible');
    if (cat.number === false) off('jerseyNumber');
    if (!d.nilOpen) off('nilInterests', 'nilOffers', 'nilAudience', 'nilPartners');
    if (!has(d.heroPhotoUrl)) off('heroPhotoAlt');
    const asked = new Set(((A.SPORT_CATALOG && (A.SPORT_CATALOG[d.sport] || A.SPORT_CATALOG.other)) || { details: [] }).details.map((x) => x.key).filter((k) => hs || !(A.HS_ONLY_DETAILS && A.HS_ONLY_DETAILS.has(k))));
    d.sportDetails = Object.fromEntries(Object.entries(d.sportDetails || {}).filter(([k, v]) => asked.has(k) && has(v)));
    d.stats = d.stats.filter((x) => has(x.value));
    d.milestones = d.milestones.filter((x) => has(x.title));
    d.nilAudience = d.nilAudience.filter((x) => has(x.value));
    d.results = d.results.filter((r) => A.RESULT_KEYS.some((k) => has(r[k])));
    if (!d.results.length) off('resultsTitle', 'resultColumns');
    if (!has(d.custom.title) || !has(d.custom.body)) off('custom');
  }

  function publicView(profile, mode = 'adult') {
    const src = A.normalizeProfile(profile), out = A.createEmptyProfile(), minor = mode === 'minor';
    src.data = A.withoutHidden(A.tidy(src.data), src.design);
    for (const k of minor ? FIRST_FIELDS : [...FIRST_FIELDS, ...ADULT_FIELDS]) out.data[k] = structuredClone(src.data[k]);
    // Highlight links are public as label + link only; video posters need their own Storage review.
    // Only rows with a link the product accepts (highlight-url.js): a title with no link, or a link that won't
    // save, would show a coach a play button that goes nowhere (Astra B02). The athlete keeps them in the Studio.
    const playable = (x) => !!String(x.url || '').trim() && (!A.isAcceptableHighlightUrl || A.isAcceptableHighlightUrl(String(x.url).trim()));
    out.data.highlightLinks = src.data.highlightLinks.filter(playable).map((x) => ({ label: x.label, url: x.url }));
    onlyShown(out.data);
    if (!minor) out.data.profileLinks = src.data.profileLinks.filter((x) => String(x.url || '').trim()).map((x) => ({ url: x.url }));
    // The design is a proposed public addition (an allow-listed presentation config), kept so the page
    // keeps its look.
    out.design = structuredClone(src.design);
    // A published page never carries a film layout: there is one Film design (v1.15), and it needs no pictures. 'list' is
    // what pages published before it hold, so theirs stays the same.
    out.design.layout = Object.assign({}, out.design.layout, { film: 'list' });
    if (minor) {
      const last = String(out.data.lastName || '').trim();
      out.data.lastName = last ? last[0].toUpperCase() + '.' : '';
      out.data.city = '';
      out.data.heightIn = null;
      out.data.weightLb = null;
    }
    return A.normalizeProfile(out);
  }

  // Sections a published page can't show yet: the editor marks them "Not public yet" and gives them no eye. Take one
  // off this list (and let its fields through above) and both change by themselves.
  const PRIVATE_SECTIONS = ['gallery'];

  /** The page while it's being edited: everything, except how to reach them, which no page ever shows. */
  function editView(profile) {
    const p = A.normalizeProfile(profile), empty = A.createEmptyProfile().data;
    p.data = Object.assign({}, p.data, Object.fromEntries(CONTACT_FIELDS.map((k) => [k, empty[k]])));
    return p;
  }

  /**
   * What a visitor would actually get, as one comparable string: the public fields, the presentation that
   * reaches a published page, and the sections the page shows, in order. Publish uses it to tell real public
   * changes from private ones (Astra B10). Hiding, moving or re-laying-out a private section (the Gallery)
   * changes nothing a visitor sees, so it doesn't count.
   */
  function publicKey(profile, mode = 'adult') {
    const v = publicView(profile, mode);
    const look = (A.LOOKS || {})[v.design.look];
    const sections = A.visibleSections ? A.visibleSections(v, look && look.order) : [];
    const design = Object.assign({}, v.design, { hidden: undefined, order: undefined, layout: Object.assign({}, v.design.layout, { gallery: '' }) });
    return JSON.stringify({ data: v.data, design, sections });
  }

  A.publicView = publicView;
  A.publicKey = publicKey;
  A.editView = editView;
  A.PUBLIC_FIELDS = PUBLIC_FIELDS;
  A.CONTACT_FIELDS = CONTACT_FIELDS;
  A.PRIVATE_SECTIONS = PRIVATE_SECTIONS;
})();
