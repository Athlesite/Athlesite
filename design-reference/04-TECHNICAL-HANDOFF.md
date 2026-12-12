# 04 · Technical handoff: frontend → backend

For CFul, answering his five questions (2026-12-12). Checked against GitHub the same day.

## 1. Source of truth

| | Where | State |
| --- | --- | --- |
| Latest approved frontend | branch **`claude/studio-design-reference` @ `d667cb0`**, folder `design-reference/` | Everything approved is pushed. It's a snapshot of Willy's design lab @ `e9676ca`. |
| Only local, not approved | `explorations/setup-premium.html` (one design exploration) | Not part of the design. Ignore it. |
| Willy's working copy | a separate local design repo (`athlesite-design/`). The branch above is refreshed from it. | Nothing in it is ahead of the branch. |
| Product (your side) | `main` @ `ef04553` (**2026-10-14**) | Your newer backend work isn't on GitHub yet. Pushing it is step 1 for "one source of truth". |

The branch adds only `design-reference/` plus two ignore lines in `eslint.config.mjs`. It changes no app code, schema, RLS, Storage, auth or env, so it can't conflict with your work.

## 2. What's functional vs. visual prototype

**The whole design is a static HTML/CSS/JS prototype.** None of it talks to Supabase. Everything that looks like
backend is simulated in the browser.

| Area | Design (prototype) | Real today on `main` |
| --- | --- | --- |
| Homepage | `homepage-v2/index.html`, the full new homepage. Visual only (claim field checks the link rule locally). | `/` (older design) |
| Sign-up | `studio-v1/studio.html?start=1`: age check → email → code + 18+ terms. **Simulated**: no email sent, any code works, nothing stored. | `/get-started` age gate + email OTP + attestation, working |
| Log in | `studio.html?login=1`: email + code. **Simulated**. | OTP sign-in |
| Athlete setup | 5 questions in the Studio (`src/studio/firstrun.js`) | `/get-started` wizard steps |
| Profile editor | `studio.html`: live page preview + tools panel/sheet, undo, 5 looks, colors, fonts, layouts, sections. **Saves to the browser** (`localStorage` + IndexedDB for photos). | `/edit-profile` form, working |
| Preview | Edit mode, and "View as visitor" (public fields only) | Preview step / profile view |
| Publish | `src/studio/publish.js`: link name, what visitors see, Publish, **Publish changes**, Unpublish. **State in memory only.** | Publish switch saved with Save, working |
| Published athlete page | `studio-v1/site.html?ex=<slug>`: 5 looks, rendered from a profile object by `src/render.js` | `/[slug]` (older design) |

In short: **your backend is the working half, and the design is the finished UI half.** Integration means
rebuilding the design's screens inside the Next.js app on top of your existing logic.

## 3. What the UI needs from the backend

Full map, row by row with lab file names: `03-BACKEND-HOOKS.md`. Field by field: `02-VISIBILITY-MATRIX.md`.

**Already exists on `main` (reuse, restyle only):** the age gate (date of birth never stored), email OTP sign-up and
sign-in, adult attestation, profile create and update, hero photo upload (server-side processing, owned Storage
paths), `is_published`, the published-profile RPC (the 18 public fields), the slug rules and reserved names.

**Missing (needs backend work):**
1. **Design settings storage:** look, palette, accent, fonts, cover, layouts, section order and hidden sections,
   as one versioned, allow-listed design JSON (proposed `design` column). Without it every page renders the
   default look. It's needed for launch.
2. **Draft vs. published copy, for "Publish changes"** (decided). Today one row plus `is_published` means
   every save goes live. Publish changes needs a published snapshot kept separately from the private draft
   (a published-revision column or table) and a "publish = copy draft → published" action. The public RPC
   reads the published copy.
3. **Autosave of the private draft** with saving/saved/failed states and a revision check, so two tabs
   don't silently overwrite each other.
4. **Link name check at Publish:** an "is this slug available" call. The format rule and reserved list
   already exist. Also, can a draft exist before its final slug? (Your open question.)
5. **New profile fields the Studio collects.** Everything beyond the 18 stays private at launch (decided).
   It still needs storage so athletes can fill it in: jersey number, tagline, stats, results, milestones,
   academics, sport details, own section, social and recruiting profile links, NIL details, level/academic
   year. These can be bounded JSONB like the design.
6. **Stats public at launch (adults):** Willy wants it, and it isn't agreed yet. It would add a
   `stats` column to the public RPC plus a review. Everything else stays out of the public read.
7. **Fonts:** the five looks load Google Fonts at runtime. They need self-hosting (all SIL OFL).

**Not needed at launch:** contact relay (Contact is hidden at launch), gallery/video thumbnails (need a Storage
policy review), guardian flow (18+ only), page-file export/import (prototype only).

## 4. Integration risks

1. **Two codebases with no shared history:** the design is plain HTML/JS and the app is Next.js/React.
   Nothing merges automatically. The screens get rebuilt in the app. Risk: overwriting tested behaviour.
   Mitigation: keep `src/lib/*` (repositories, save/read decisions, participation, age gate, media) and the
   server actions as they are, and replace only the components and pages.
2. **Renderer choice:** the five looks are a string renderer (`render.js` + `looks/*.js` + `site/*.css`
   + `site/site.js`), shown in an iframe `srcdoc`. Options: port the templates to TS and render on the
   server, or rebuild them as React components. Either way the public projection must run *before*
   rendering, and `site.js` (fitting, nav, motion) has to run client-side.
3. **Data model gap:** the Studio's profile is a superset of `AthleteProfileData` (§3.5). Two mismatches
   to settle:
   - `heroPhotoPositionY` defaults to 0.3 in the design and 0 in the product, so existing crops would
     shift.
   - The Studio adds a `committed` recruiting status. The product allows only `open`, `not_open` and
     `undecided`.
4. **Single-row publishing (§3.2):** without a draft/published split, the Studio's autosave would publish
   every keystroke on a live page.
5. **Device storage:** the Studio saves to `localStorage`/IndexedDB. That has to be removed entirely in the
   port (PR #26 rule). Before sign-in, state stays in memory only.
6. **`main` is stale on GitHub:** if your current backend isn't pushed, the integration branch would start
   from October code. Push first, then branch from it.
7. **Homepage performance:** scroll-driven sections and heavy imagery. It was tuned at Willy's real display
   (DPR 1.5, 120Hz). Keep the effects to transform/opacity and re-measure after porting.
8. **Licences:** the Reel/Folio motion needs the motionin licence terms before shipping. Example photos are
   Pexels (free licence, credited).

## 5. Tomorrow's changes and a stable version

- **Willy's planned changes (next session):**
  1. **Homepage:** make the close (X) button on an opened example preview easier to find (CFul's feedback).
  2. **Wider example athletes:** add pro and amateur athletes and more sports (gymnastics, snow sports,
     dance), as below. This adds new levels and sports to the Studio's catalog and new example pages, so
     the homepage wheel can show them.

  Both are design/UI only, with no new backend needs beyond what §3 lists.
- **Proposed stable point:** once tomorrow's changes are approved, Willy's AI refreshes this branch and
  tags it **`design-v1`**. Build against that tag. Anything after it lands as a short, listed change on
  top, never a silent replacement.
- **Proposed integration order:**
  1. CFul pushes the current backend to `main`.
  2. Make an integration branch from it.
  3. Add the design storage and the draft/published split (schema).
  4. Port the athlete page looks and `/[slug]`.
  5. Port the Studio (setup + editor + publish) onto the existing save/upload/publish logic.
  6. Port the homepage last. It's the most self-contained.

## Planned before `design-v1`: wider examples (CFul's idea)

CFul suggested showing pro, amateur and Olympic-sport athletes (gymnastics, snow sports, dance). With an 18+
launch this fits better than the current set: 9 of the 15 examples are high schoolers, most of whom couldn't
sign up yet. It's Studio work as well as homepage work:
- The Studio only knows two levels (high school, college) and 15 sports.
- New levels (pro, club/amateur, adult) and new sports (gymnastics, skiing/snowboarding, dance) mean new
  catalog entries (positions, stats, words), new example pages, and photos.
