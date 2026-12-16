# Session 10 (2026-12-13 to 12-14): CFul's feedback and his competitive plan

Willy's direction: "i want us to be the best, so do whatever it takes." The source for this session is CFul's
"Competitive Differentiation & Studio Action Plan" (2026-12-14), plus his notes from building his own page.

## Several positions (CFul: "I was only able to choose defender")
1. **Setup and the editor take up to three positions.**
   - In setup, the chips toggle, and "Or add your own" joins the end.
   - In the editor, chips under the Position box toggle into its line. The box stays editable and shows
     exactly what the page shows. Each tap is its own undo step.
   - The first position picked leads: it chooses the stat ideas.
2. **Stored as one line in the existing `position` field**, e.g. "Defender & Midfielder" or "Singles, Doubles &
   Mixed doubles". The public field, the schema and the public read don't change.
   - Only commas and "&" separate positions, because catalog labels use slashes ("Kicker / Punter").
   - Competitors' samples show the same thing ("SS / RHP", "RHP / 1B").
3. **The line keeps to 50 characters** (it was 40).
   - At 40, real trios were blocked: "Quarterback, Running back & Wide receiver" is 41 characters.
   - 60 was stress-tested across all five looks, every cover, at 1440, 390 and 320 px. Nothing broke, but
     covers on 320 px phones got busy, so the limit is 50. That fits every pair in every sport and the usual
     trios.
   - CFul's draft validator allows 500 characters, so this limit is the design's own.
   - Greyed-out chips say why ("won't fit on one line… take one off").
4. **The question for tennis and pickleball now reads "Singles, doubles or both?".**

## From the competitive plan
Competitor sample pages checked on 2026-12-14: The Athlete Page, SportsPage, ShowcaseMe and ProspectMade. Almost all
of them use the same cover: a giant condensed name, "Watch highlights" + "Contact", and key numbers in the
first screen. Our five truly different looks are the edge, so we keep all five and don't cut to three.

5. **Film button on every published page.** The nav's one button holds Contact. Contact is hidden at launch,
   so with no contact the button is "▶ Watch film" ("▶ Film" on phones), in each look's own nav style.
   - Before this, Highlight, Editorial and Portrait had no film link in a phone's first screen.
   - Now every look gets a coach to the film in one tap, from every screen.
6. **"Darken the photo behind your words"** (Cover panel, on by default), stored as `design.layout.shade`.
   - Turning it off shows the photo as shot. A short fade stays at the bottom, and the words get a soft shadow
     in the page colour.
   - It applies only to covers that darken the photo: Cinematic Left and Center, Highlight Big number and
     Center, Editorial Magazine cover. The others say there's nothing to darken.
   - Rhys's "dark by design" cover (session 9, item 10) now has its fix.
7. **Highlight's Crimson is a true red:** `#E5202E` (hue 356°), was `#F0284A` (350°, leaning pink). White on it
   reads better than before (4.59 vs 4.11).
8. **Motion: Full / Calm / Off** (Design screen), stored as `design.motion`.
   - Calm: soft fade-ins only, no scroll moments.
   - Off: the same as a visitor's reduce-motion setting; the opening doesn't play.
   - A visitor's own reduce-motion setting always wins.

## For CFul's contract (`src/lib/design-settings.ts`)
Two additions to the design JSON. Both are presentation only, with defaults that keep every existing page as it is:
- `layout.shade`: boolean, default `true`.
- `motion`: `"full" | "calm" | "off"`, default `"full"`.

His strict parser rejects unknown keys, so these must be added there before the Studio saves them.

## Not changed, and why
- **Stats on the cover:** Cinematic, Highlight and Prospect already show up to three stats on the cover. At
  launch, stats are private, so public covers fall back to height alone. Getting stats public for adults at
  launch is the biggest coach-scan lever, and it's a founder decision, not a design one.
- **Three starters:** the plan itself calls this "not finalized". Cutting finished, tested looks saves nothing.
- **A React rewrite of the lab:** porting into the Next.js app is the integration step (04 §4.2).

## design-v1.3: sharing (Willy: "do whatever it takes")
Research behind it: our pages had no link preview, no print version, no "last updated" date and no QR code, and
Publish stopped at "copy link". For a product that is "one link you share", sharing is the product.

9. **Link preview.** The page head has description, Open Graph and Twitter tags, built from public fields only.
   The preview image is `share.html?format=link`: the athlete's own cover card plus their name, sport, class and
   link, at 1200×630. In the product it's a server route (Next.js `opengraph-image`), so `og:image` comes from
   `opts.shareImage`.
10. **Share kit in Publish, once live:**
    - the link preview itself ("How your link looks when you text it");
    - a QR code, downloadable as a 1200px PNG;
    - a story image (1080×1920, `share.html?format=story`);
    - the coach sheet.

    It always shares the **published** version, never the draft. With waiting changes it says so.
11. **The coach sheet:** one printed US Letter page, built into every athlete page and hidden on screen. Printing
    any Athlesite page prints only this (`base.css` `@media print`), so a coach who prints a page gets the sheet,
    not a messy printout.
    - It holds the photo, name, sport and position, and the facts (height, weight, class, from; school and GPA
      once public).
    - It holds the stats once public, the film links written out (paper can't be clicked) and the bio.
    - A QR code leads back to the page, with "Updated December 2026".
    - Verified as exactly one page for three examples and a full test athlete.
12. **"Updated December 2026"** at the end of the page and on the sheet, from `opts.updated`: the last publish
    date. The Studio's visitor view shows today's date, as it would read if published now.
13. **QR codes without a library** (`src/qr.js`): byte mode, error correction level M, versions 1–10. An
    independent decoder in the test checked six links. It reads back the format bits, unmasks, de-interleaves and
    checks the Reed–Solomon maths, and all six decoded back exactly. Willy's phone gets the final say. The product
    can use an npm package instead.

## Film links follow the product's rule (CFul, 2026-12-15)
14. **`src/highlight-url.js` is a step-for-step copy of CFul's `src/lib/highlight-url.ts`.** 60,027 addresses
    compared, 0 differences.
    - In the film editor, the Link field shows a red message right under it when a link won't save: it requires
      https, and allows an empty row while it's being filled in.
    - The message appears once the athlete leaves the field and clears as soon as the link is fixed. What they
      typed is never removed.
    - The page links only accepted links; accepted YouTube forms get https.
    - Recruiting-profile links aren't covered by his rule and are unchanged.
15. **Fixed while testing:** fast typing could leave "Transition was skipped" errors in the console. The preview
    skips an older colour cross-fade for a newer one on purpose; its promises are now handled.
16. **Calm now really is calmer (Willy spotted Full and Calm moving the same).** Calm had only turned off the scroll
    moments. The covers' entrances (Highlight's photo punch, name slide and number slam, the other looks' zooms
    and rises) and Highlight's endless ticker still ran.
    - Calm now means "things fade, nothing travels": every animation inside `<main>` is replaced by one soft fade.
    - Measured on all five looks: Full has 4–5 moving animations, Calm has 0.
    - Off was already fully still on the page. The one "running" animation it showed was the lab's "Example"
      label, not part of an athlete's page.
