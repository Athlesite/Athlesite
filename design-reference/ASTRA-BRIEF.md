# Brief for GPT-6.3 Astra: exploring Athlesite's design

Read this before you change or propose anything.

## What Athlesite is
Athlesite gives an athlete one professional, shareable website: one link they own. Athletes build it themselves in
the **Studio**, an editor with a live preview. They choose one of **five looks**, then colours, fonts, cover layouts,
and section order and visibility. Visitors are mostly coaches and scouts, often on a phone, often with ten seconds
to spare. The launch is for adults (18+) only.

## Your role
You are a **design explorer and reviewer**, not the builder of record.
- **Work only inside `athlesite-design/explorations/astra/`** (or your own copy of the repo).
- **Never edit `studio-v1/` or `homepage-v2/`.** Another assistant maintains them, with 35 test groups behind them.
- **Deliver** a short note (what, why, which files you'd change) plus screenshots, and a self-contained HTML file or
  a patch limited to the files you name.
- Willy (founder, design) decides what goes in. CFul (founder, backend) owns data, auth, storage and publishing.

## How to see the design
Plain HTML, CSS and JS; open the files in a browser. No build step.
- `studio-v1/site.html?ex=jordan-bell`: an athlete page. Other examples: `maya-rodriguez`, `rhys-calloway`,
  `naomi-sutton`, `tyler-brooks`, `priya-raman` and nine more in `studio-v1/examples/`.
  - Add `&look=cinematic|editorial|highlight|portrait|prospect` to change the look.
  - Add `&view=public` to see what a visitor sees at launch.
- `studio-v1/studio.html?ex=jordan-bell`: the editor. Add `&device=phone` for the phone layout.
- `studio-v1/share.html?ex=jordan-bell&format=link|story`: the share images.
- `homepage-v2/index.html`: the marketing homepage.

## Where things live
| File | What it does |
| --- | --- |
| `studio-v1/src/render.js` | Builds every athlete page from a profile object (nav, sections, footer, print sheet) |
| `studio-v1/src/looks/*.js` | Each look: its palettes, font pairings, cover layouts, hero and signature sections |
| `studio-v1/src/site/*.css` | `base.css` (shared) plus one stylesheet per look |
| `studio-v1/src/site/site.js` | Runtime on the page: reveals, sticky nav, scroll moments |
| `studio-v1/src/profile.js` | The data model: `data` (content) and `design` (look settings) |
| `studio-v1/src/public-view.js` | What a published page may show at launch: 18 public fields only |
| `studio-v1/src/studio/*` | The editor |
| `studio-v1/DECISIONS-SESSION-*.md`, `HANDOFF.md` | Why things are the way they are. Search these before proposing a change. |

## Rules you can't infer from the code
1. **Five truly different looks are the product's edge.** Competitors share one template ("giant condensed name +
   Watch highlights + Contact"). Don't converge the looks toward each other or toward that pattern.
2. **No Apple look-alikes.** No Apple device bezels, notches or Dynamic Islands, and no copy of Apple's "liquid
   glass" style one-for-one. The plain, generic phone frame on the homepage and in the Studio is approved: it
   has no brand details.
3. **The athlete's page is the loudest thing.** The Studio's own interface stays quiet and neutral.
4. **No AI-looking design.** Avoid generic gradients, glow, templated cards, and copy that sounds generated. Real
   photos only; no AI-generated athletes.
5. **Public vs private.** At launch a published page shows only: name, sport, position, class, city and state,
   height and weight, bio, cover photo, and film links. Stats, results, gallery, school and contact are private
   for now. A design must work with only the public fields.
6. **Motion:** keep effects to `transform` and `opacity`. Respect `prefers-reduced-motion` and the athlete's
   Motion setting (Full / Calm / Off). No GSAP, Lenis or React Bits.
7. **Accessibility:** small text at 4.5:1 contrast, keyboard reachable, 44px touch targets on phones.
8. **Performance:** judge smoothness on a real laptop (2560×1600 at 150%, 120Hz, Intel Iris Xe) and on a real
   phone, not a fast desktop.
9. **Fonts:** Google Fonts (SIL OFL) only. No Fontshare ITF fonts in the athlete font picker.
10. **No backend:** no Supabase, SQL, auth, storage, keys or publishing logic. New saved settings need CFul's
    contract (`src/lib/design-settings.ts` in the product repo), so flag them; don't invent them.

## Good first jobs
- **Video review:** Willy records his phone using the Studio and a published page. You return timestamped problems
  with a proposed fix for each.
- **One visual exploration**, e.g. a glass treatment for nav, menu and play buttons over cover photos in one look.
  It must also look right as plain frost, because Safari doesn't support the refraction filters.
- **A fresh-eyes critique** of the five looks: what's generic, what's confusing, what a coach misses in ten seconds.
