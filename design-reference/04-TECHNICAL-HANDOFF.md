# 04 · Technical handoff: frontend → backend

For CFul, answering his five questions (2026-12-12). Updated 2026-12-14 for `design-v1.2` (§7).

## 1. Source of truth

| | Where | State |
| --- | --- | --- |
| Latest approved frontend | tag **`design-v1.2`** on branch `claude/studio-design-reference`, folder `design-reference/` | Everything approved is pushed. It's a snapshot of Willy’s design lab @ `93f77ec`. |
| Only local, not approved | `explorations/setup-premium.html` (one design exploration) | Not part of the design. Ignore it. |
| Willy's working copy | a separate local design repo (`athlesite-design/`). The branch above is refreshed from it. | Nothing in it is ahead of the branch. |
| Product (your side) | `main` @ `d1640d2` (2026-12-13: design settings, PRs #38/#39, #41) | Draft storage, autosave and Publish changes are still in flight (PR #40). |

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
   as one versioned, allow-listed design JSON. **Built since this was written:** `src/lib/design-settings.ts`
   and its persistence on `main` (PRs #38/#39). It matches the Studio exactly (§6).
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
   academics, sport details, own section, social and recruiting profile links, NIL details, level
   (high school, college, pro, club & amateur), academic year, league (pros). These can be bounded JSONB like the design.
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

## 5. The stable version: `design-v1`

**Build against the tag `design-v1`.** It's this branch with both of the planned changes done and approved:

1. **Homepage:**
   - The close (X) on an opened example is easier to see.
   - A click anywhere on the dimmed area closes it too.
   - The copy says 18+ at launch.
2. **Wider example athletes** (CFul's idea). The examples now include pros, a club/amateur athlete and new
   sports:
   - **Mix:** 3 high school, 7 college, 4 pro, 1 amateur.
   - **New sports:** gymnastics, skiing & snowboarding, and dance.
   - **New levels:** the Studio gained "Pro" (team, league) and "Club & amateur" (club). Both say "Open to
     partnerships" where students say "Open to NIL". The only new data field is `league`, private like the
     other extras (`02-VISIBILITY-MATRIX.md`).

Both are design/UI only, with no new backend needs beyond what §3 lists. Anything after `design-v1` lands as
a short, listed change on top (a new tag, `design-v1.1` and so on), never a silent replacement.

**Proposed integration order:**
1. CFul pushes the current backend to `main`.
2. Make an integration branch from it.
3. Add the design storage and the draft/published split (schema).
4. Port the athlete page looks and `/[slug]`.
5. Port the Studio (setup + editor + publish) onto the existing save/upload/publish logic.
6. Port the homepage last. It's the most self-contained.

## 6. `design-v1.1`: checked against your merged backend (2026-12-13)

**The changes since `design-v1`:**

1. **Design settings now match your contract exactly.** I checked `src/lib/design-settings.ts` on `main` against
   the Studio. All of these are identical:
   - every look's palette, font-pairing and cover ids;
   - the section keys and their default order;
   - the layout options and the defaults.

   The one difference was ours: the Studio's design object still carried an unused placeholder,
   `mark: { kind, text }`. Your `parseDesignSettings` rejects unknown keys, so it would have refused every save.
   It's gone. The Studio's loader now also drops any design or layout key your contract doesn't list, so pages
   saved earlier come out clean.
2. **Save status reads "Draft saved"** (also "Saving…" and "Couldn't save your draft"). It replaces "Saved on this
   device". This is the wording for your autosave of the private draft (PR #40).
3. **Computer view on phones.** The Studio already had a Desktop / Phone switch in its toolbar on computers. On
   a phone, "View as visitor" now shows a **Phone / Computer** switch. Computer view shows the full desktop
   page shrunk to the phone's width (about a quarter size) for checking layout, photos and colours.
   - Editing always uses the phone view, because a quarter-size page is too small to tap.
   - Code: `setSmallView` in `src/studio/preview.js` and `.pv-size` in `studio.css`.

**Your five asks for the frontend:**

| Ask | Where it is in the design |
| --- | --- |
| All five styles on desktop and mobile | Every look at desktop and phone sizes, covered by the design tests (`tools/run-all.js`) |
| Desktop/mobile preview in Studio | Toolbar Desktop / Phone on computers. Phone / Computer in visitor view on phones (above). |
| Clear Save, Preview, Publish Changes | **Save** = autosave with a status line, so there's no Save button. A second button beside Publish would make athletes wonder which one puts the page live. **Preview** = "View as visitor" (public fields only). **Publish / Publish changes / Unpublish** = `src/studio/publish.js`. Publish changes only lights up when something public changed. |
| Edit without losing changes | Autosave after every change (debounced 400 ms), a save when the tab closes, and undo/redo. All of it is in `src/studio/store.js`, where `commit()` is the single entry point. Your draft autosave plugs in there. |
| Clean handoff | This file, plus `02-VISIBILITY-MATRIX.md` (fields) and `03-BACKEND-HOOKS.md` (every place the UI touches the backend) |

**Lab-only things not to port:**
- the **File** menu (Save to a file, Open a file, Ctrl/Cmd+S), which is the prototype's stand-in for an account;
- the **test athlete** picker;
- the `?a=`, `?ex=` and `?device=` URL switches;
- `localStorage`/IndexedDB storage (§4.5).

"Start a new page…" stays a product question: should an account have one page or several?

## 7. `design-v1.2`: your feedback and the competitive plan (2026-12-14)

The full reasoning is in `studio-v1/DECISIONS-SESSION-10.md`.

**Changes:**

| Change | Data impact |
| --- | --- |
| **Several positions** (your note). Up to three, picked in setup or the editor: "Defender & Midfielder", "Singles, Doubles & Mixed doubles". The first one leads. | None. One line in the existing `position` field. The line keeps to 50 characters, well inside your validator's 500. |
| **Film button on every published page.** With Contact hidden at launch, the nav's button becomes "▶ Watch film" ("▶ Film" on phones), in every look. A coach reaches film in one tap from any screen. | None |
| **"Darken the photo behind your words"** (Cover panel). Off shows the cover photo as shot. This is the plan's "no-tint hero". | New `design.layout.shade`: boolean, default `true` |
| **Motion: Full / Calm / Off** (Design screen). Calm = soft fade-ins only. Off = the same as reduce-motion, and no opening. A visitor's own reduce-motion setting always wins. | New `design.motion`: `"full" \| "calm" \| "off"`, default `"full"` |
| **Crimson is a true red** (`#E5202E`, was pink-leaning `#F0284A`). | None. Palette ids are unchanged. |

**Contract work for you:** `design-settings.ts` needs the two new keys above. Your parser rejects unknown keys, so
until they're added, saves that include them would be refused. Both have defaults that leave every existing page
unchanged, so `normalizeDesignSettings` can fill them for older rows.

**On the plan's asks:**
- **We keep all five looks.** The plan's "Momentum" is our Highlight. The competitor samples (The Athlete Page,
  SportsPage, ShowcaseMe, ProspectMade) nearly all share one cover pattern, so five truly different looks is
  our edge.
- **Stats on the cover already exist** in Cinematic, Highlight and Prospect. At launch, stats are private, so a
  public cover falls back to height alone. Making stats public for adults at launch is the single biggest
  improvement for a coach's first look. It's your call.
- **Done in the design:** the colour accents (a true crimson, a yellow), reduced motion, the mobile preview, and
  section show/hide and order.
