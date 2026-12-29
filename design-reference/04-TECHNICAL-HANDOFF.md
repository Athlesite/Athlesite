# 04 · Technical handoff: frontend → backend

For CFul, answering his five questions (2026-12-12). Updated 2026-12-15 for `design-v1.4` (§11).

## 1. Source of truth

| | Where | State |
| --- | --- | --- |
| Latest approved frontend | tag **`design-v1.16`** on branch `claude/studio-design-reference`, folder `design-reference/` | Everything approved is pushed. It's a snapshot of Willy’s design lab @ `ad9998a`. |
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
8. **Licences:** the Folio motion needs the motionin licence terms before shipping. Example photos are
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
| **Motion: Full / Calm / Off** (Design screen). Calm = things fade, nothing travels: no slides, zooms, tickers or scroll effects (fixed in v1.3; before, Calm still ran the cover entrances). Off = the same as reduce-motion, and no opening. A visitor's own reduce-motion setting always wins. | New `design.motion`: `"full" \| "calm" \| "off"`, default `"full"` |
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

## 8. `design-v1.3`: sharing (2026-12-14)

| Change | Backend need |
| --- | --- |
| **Link preview tags** (description, Open Graph, Twitter) from public fields only | In the app: `generateMetadata` for `/[slug]` |
| **Link preview image:** the athlete's cover card plus name, sport, class and link, at 1200×630 (`share.html?format=link`) | A server route that renders it to PNG from the **published** copy (Next.js `opengraph-image` / `ImageResponse`) |
| **Story image** at 1080×1920 (`share.html?format=story`) | The same kind of route, downloaded from the share kit |
| **Share kit in Publish:** preview, QR code (PNG download), story image, coach sheet. Always the published version, never the draft. | The routes above. The QR can be made in the browser (`src/qr.js`, or an npm package). |
| **Coach sheet:** printing any athlete page prints one clean US Letter page (photo, facts, film links written out, bio, QR code, "Updated …") | None. It's print styles on the page itself. |
| **"Updated December 2026"** on the page and the sheet | The page needs its last-published date. Your published copy has it (or `updated_at`), but it isn't in the public read yet. Adding a `published_at` to `get_published_profile_by_slug` is the one new public field this asks for. |

Nothing here changes what a visitor can see beyond that date. Every image and the sheet are built from the public
projection.

## 9. Proposal for you: four private fields (not built yet)

From the competitor research (Athlete Intro shows a source on every stat; SportsPage has a schedule) and the
competitive plan ("verified/sourced stats", "athletic schedule"). Each would start **private**, like the other extras,
until you approve it for the public read:

1. **Stat source.** Each stat gets an optional source: Self-reported / Coach or program / Laser-timed / Fully
   automatic timing (FAT). Coaches discount self-reported numbers, so this is cheap credibility. One enum per stat
   item.
2. **Schedule ("See me play").** Upcoming games, showcases and camps: date, event, place, and an optional link.
   Coaches scout live. A bounded list, with past dates dropped on render.
3. **Coach reference.** The athlete's high school or club coach (name, role, team). Their contact should go through
   the Contact relay, never a public email.
4. **More academics:** class rank, test scores and honors, all optional. Today we have GPA and intended major only.

Also for you to weigh: **playing film on the page** in a viewer, instead of sending coaches off to YouTube or Hudl.
That keeps them on the athlete's page, but it loads a third-party player (YouTube's privacy-enhanced
`youtube-nocookie` embed, Hudl, Vimeo) on every visit. That's a privacy and cookie-banner question, so it isn't
built.

All four are bounded JSON like the other private extras. If you agree, I'll design the Studio and page side against
whatever shape you'd like to store.

## 10. Film links follow your rule (2026-12-15, your request)

The Studio now uses **your exact rule** (`src/lib/highlight-url.ts` on main). It's copied step for step into
`studio-v1/src/highlight-url.js`. Both were run on 60,027 addresses (your edge cases plus generated ones) and
gave **0 differences**.

| You asked | What the Studio does |
| --- | --- |
| Require HTTPS for non-empty film links | Anything your rule refuses gets a message: `http://`, no scheme (except the YouTube forms you allow), IP addresses, user names, `xn--` names, bad ports, spaces, other schemes. |
| Allow an empty URL while the row is being filled in | An empty Link shows nothing. |
| A clear message right under the field | A red line under the Link box, saying what to fix: "change http:// to https://", "Add https:// to the start", "A link can't have spaces", and so on. It appears once the athlete leaves the box, not mid-typing, and clears the moment the link is fixed. The input gets `aria-invalid` and `aria-describedby`. |
| Don't delete what the athlete typed | Nothing is changed or removed. The text stays exactly as typed. |

**On the page:** only links your rule accepts are linked. The YouTube forms typed without `https` (your embeddable
ones) get `https://` added for the link.

**One thing for your adapter:** a draft holding an invalid link fails your `insecure-url` check, so an autosave
would be refused while the athlete is mid-fix. The Studio keeps their text either way. For the save, I'd suggest
**saving the rest of the draft with that row's `url` sent as `""`** (your empty-slot case) and keeping the typed
text in the editor. Then the status line still says "Draft saved", and the row saves for real once it's fixed.
The alternative is to hold the whole save and show "Not saved: fix the link". Your call.

## 11. `design-v1.4`: Astra's audit, Phase 1 (2026-12-15)

An outside review (GPT-6.3 Astra) of v1.3 found 46 issues across the Studio, the athlete pages and the homepage.
Claude checked each one against the code and our decisions, and Willy approved the plan. v1.4 fixes the
correctness, privacy and accessibility ones.

**Every change, with its reason and whether it touches your side, is in `design-reference/CHANGES-v1.4.md`.**
The ones that matter for the backend:
1. **Film rows with no link, or a link your rule refuses, never reach visitors.** The published page should drop
   them the same way.
2. **"Publish changes" counts only changes a visitor would see** (`A.publicKey` in `public-view.js`). Hiding or
   moving a private section isn't one.
3. **A first name is required on every publish,** not just the first.
4. **The save-failure UI retries every 5 seconds in the lab only** (browser storage). As you said, the product must
   confirm an uncertain save before retrying.
5. **Share images fit long names and links.** Your server-rendered versions need the same fitting.
6. **"Updated …" is the publish date** (the `published_at` from §8).
7. **FAQ 01 and 05 now describe exactly the 18 public fields.** If stats go public, they change back.
8. **The age step's wording changed.** Mirror it in `/get-started` if you agree.

From 2026-12-15 this session also owns the homepage, so homepage fixes come from here too.

## 12. `design-v1.5`: Astra audit Phase 2 (2026-12-15)

Each look sharpened for coaches, plus homepage clarity. Every change is in `design-reference/CHANGES-v1.5.md`.
Nothing new is needed from the backend: it uses only the 18 public fields.

## 13. `design-v1.6`: Sideline, five looks on the homepage, example copy (2026-12-16)

Astra's three creative explorations, reviewed and approved. Every change is in `design-reference/CHANGES-v1.6.md`.
One contract change, which you approved on 2026-12-16: Highlight's covers become
`["sideline", "number", "block", "center"]`. Sideline is the new default, so saved pages with `cover: ""` show
Sideline; saved `number`, `block` and `center` are unchanged. Check the empty-cover fallback and older saved
selections when you integrate.

## 14. `design-v1.7`: three athletes back, their own styles, combat sports (2026-12-16, your notes)

Every change is in `design-reference/CHANGES-v1.7.md`. Nothing is needed from the backend: sport is free text.
- Examples 15 → 18: Kenzie Morales (softball), Owen Castellanos (lacrosse) and Mateo Ruiz (wrestling) are back
  with their original styles; Dane, Rhys and Naomi have styles of their own.
- Studio sports: boxing, MMA, Muay Thai & kickboxing, Brazilian jiu-jitsu, judo, taekwondo, karate, fencing.

## 15. `design-v1.8`: Astra's Round 3 (2026-12-16)

Every change is in `design-reference/CHANGES-v1.8.md`. No new saved fields, settings or contract changes.
Worth mirroring when you port: the Studio's "what visitors can see" wording and "Show in Edit" on private
sections (A2), the next-step rules (A1), the link-only film sections (B1) and the printed coach sheet (C2).
The homepage headline is now your line, "Your sport. Your story. Your website."

## 16. `design-v1.9`: phone-first (2026-12-20, your phone test)

Every change is in `design-reference/CHANGES-v1.9.md` (§5 lists Astra's pre-commit review). Phones get their own
design; desktop is unchanged. No new saved fields, settings or contract changes.
Worth mirroring when you port the phone Studio: the dock (My page / Design / your cover as Preview) replacing the
Peek/Split/Full sheet, full-screen tools, the reveal after setup, and the dock's rules (always a way back from
Preview, out of the Tab order when out of reach, tucks only on the athlete's own scrolling). To try it on a phone,
open `design-reference/v1.9-phone.html`. `COPY-STUDIO-STATES-for-CFul.md` is the save, conflict and signed-out
wording for your connected Studio (signed-out keeps the page hidden, as you decided).

## 17. `design-v1.10`: buttons, publishing, and Astra's full review (2026-12-21)

Every change is in `design-reference/CHANGES-v1.10.md`. No new saved fields, settings or contract changes.
Worth mirroring when you port:
- The button system (`studio.css` `:root`: `--fill`, `--lit-ink`, `--lit-blue`, `--card`): no outlines, blue only
  for Publish and Copy link.
- The "Your page is live" share screen (`publish.js`), built only from the published snapshot, Share included.
- Emoji-safe initials (`profile.js` `initials`), which the card renderer uses.
- Saving: a revision check so a stale tab never overwrites a newer save, and a page ID so a different athlete is
  never live at the last athlete's link (`store.js`). The connected Studio's versions of both are yours.
- Visitor hides the editing page instantly (`preview.js` `setMode`).
`tools/studio-safety.js` reproduces each of these.

## 18. `design-v1.11`: the white top bar, five looks on any example, and a full bug sweep (2026-12-22)

Every change is in `design-reference/CHANGES-v1.11.md`. No new saved fields, settings or contract changes: match the
design allow-list to v1.10. Worth checking in the connected Studio (§4 there):
- Publish what was reviewed: send the revisions from when the review opened, and review again on a mismatch.
- Don't delete a draft photo the moment it's replaced or removed; Undo or a second tab may still need it.
- The username isn't an undo step, so the saved and live links always agree.
- Opening another page never costs the athlete their own draft.
`tools/studio-sweep.js` reproduces each of these.

## 19. `design-v1.12`: the new login, and two rules from the publishing review (2026-12-23)

Every change is in `design-reference/CHANGES-v1.12.md`. No new saved fields or settings: match the design allow-list to
v1.10.
- The returning athlete's login (`login.js`, `login.css`). Put it on your existing email-code sign-in. `DEMO` in
  `login.js` is a sample code for trying the screens: it must never reach the product.
- The link can't change after the first publish, also while unpublished (your `slug:locked`).
- Hiding Details also hides height and weight: blank them at commit when `hidden` contains `details`.
- Only `hidden` hides a section. Save `order` as `null` or complete.
`tools/studio-login.js` and `tools/studio-account.js` check these.

## 20. `design-v1.13`: a full sweep, then a pass as an athlete and as a visitor (2026-12-23)

Every change is in `design-reference/CHANGES-v1.13.md`. Fixes only. No new saved fields or settings: match the design
allow-list to v1.10. Worth checking in the connected Studio:
- A photo or poster belongs to the page, and the video, it was picked for: check again after the upload finishes.
- Clean half emoji and NUL characters out of text before saving, and trim text when publishing.
- If a phone reloads the page during the email-code step, bring the athlete back to that step.
`tools/studio-hardening.js` and `tools/people.js` reproduce these.

## 21. `design-v1.14`: Folio, after CFul's feedback (2026-12-27)

Every change is in `design-reference/CHANGES-v1.14.md`. Only the Folio gallery layout changed. No new saved fields or
settings: match the design allow-list to v1.10. The gallery isn't public yet, so visitors don't see this at launch.
- The page never moves on its own, photos move up with the scroll, and an opened photo shows whole.
- Port `overflow:clip` on `.folio-stage` as it is: with `hidden`, tabbing to a photo scrolls the stage out of place.
- `35svh` in `showcase.css` and `step` in `site.js` are the same number.
`tools/folio.js` checks these.

## 22. `design-v1.15`: everything public, a new Film, photos anywhere (2026-12-28)

Every change is in `design-reference/CHANGES-v1.15.md`, with a "For the port" note under each. **No new saved fields.** What needs you:
- **The public list** (18+ pilot): `FIRST_FIELDS`, `ADULT_FIELDS` and `CONTACT_FIELDS` in `src/public-view.js`. The server read and
  `commit_publication` have to change together, after your review. Until then, keep your current list.
- **Hiding a section blanks every field in it** (`A.HIDES` in `src/profile.js`), and an answer the athlete took back is not public
  (`onlyShown`). Both have to happen on the server.
- **The homepage lines about what is public** go live only together with that server change.
- **Film:** `film()`, `filmClips()` and `filmPrint()` in `render.js`, `src/site/signature.css`, `mountSignature()` in `site.js`. Keep
  `layout.film` in your allow-list so older pages still open; nothing reads it now. Never set `opts.example` for a real page.
- **Photos** dropped or pasted use the same upload path as the buttons, so your checks cover them. The automatic fit only fills
  the focus point you already store.

`tools/check-visibility.js`, `film.js`, `studio-drops.js` and `studio-fit.js` check these.

## 23. `design-v1.16`: the Album gallery, a new footer, one logo (2026-12-28)

Every change is in `design-reference/CHANGES-v1.16.md`. **No new saved fields, no schema, RLS or Storage change.** What needs you:
- **The logo.** `src/components/ui/Logo.tsx` still draws an older A. The official files are in `brand/` here and in both
  `assets/brand` folders: `athlesite-mark-metal-on-dark.webp`, `athlesite-mark-metal-on-light.webp`, and the lettering as SVG.
- **One wrong sentence in the setup:** the level question said the answer "stays private". It's public under the agreed list, and so is the
  class year on the same screen. Remove it if you ported it.
- **`layout.gallery`** is now `''` (Album) or `'folio'`. Keep accepting `'strip'` and `'feature'` from older pages and read them as `''`.
- **The Gallery is still not public.** `public-view.js` is unchanged, and a published page has nothing of it, not even its files.
- **Homepage footer:** its *Create your Athlesite* link carries a valid typed name as `&slug=`, by the same rule as Claim it. The server
  still has to check the name again.

`tools/album.js`, `homepage-footer.js` and `homepage-s3.js` check these.
