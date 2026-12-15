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
