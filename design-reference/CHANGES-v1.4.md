# design-v1.4: what changed (for CFul)

The fixes from Astra's audit of design-v1.3 (46 findings, reviewed by Claude with Willy, 2026-12-15).
Each line says what changed, why, and **whether it touches your side**. Design-only: no schema, RLS, Storage,
auth or env changes. Finding numbers (B01, T23…) refer to the audit.

Legend: **Your side: none** = the design only. **Your side: note** = the product should behave the same way;
nothing is needed from you unless you'd like it.

## Athlete pages and the public view

- **Film only counts when it plays (B02).** The public view (`public-view.js`) keeps only film rows whose link your
  rule accepts and isn't empty. A title with no link no longer gives a coach a Film section, a "Watch film"
  button or a play icon that goes nowhere. In the Studio and the examples, a title with no link shows no play
  icon, and Edit mode says "No link yet". **Your side: note.** The published page should drop link-less or
  invalid rows the same way, or never store them as public.
- **The print sheet shows only what the page shows (B01).** A hidden Film or Story section stays off the paper.
  Hiding Details removes height, weight, location, school and GPA from the sheet. Stats print only if the Stats
  section is visible (and public). **Your side: none.**
- **Print sheet details (T25).** Film links are real clickable links in the PDF, with "+N more videos on the
  page" past five. The bio is a clean excerpt (it ends at a sentence) instead of a cut-off line. With no film,
  the QR caption stops mentioning film. **Your side: none.**
- **No invented names (B03).** A page with no surname used to say "Kai Name". "Your Name" is now an Edit-mode
  prompt only. A one-name athlete gets a clean one-name cover, footer, card and sheet in every look. **Your
  side: none.**

## Publishing (Studio Publish dialog)

- **"What visitors will see" lists real values (B11):** "Football · Wide receiver", "6′1″ · 185 lb", "Your bio (53
  words)", "2 film links". It's built from the same projection and visible sections as the visitor view, so a
  hidden section is never promised. It also lists, separately, what's **hidden by you**, film rows with **no
  working link yet**, and what's **private for now**. A reminder sits under it: "Your bio, photo and film titles
  are public. Check them for school names, contact details…" (T03). **Your side: note.** The product's publish
  review should use the same visible content.
- **Only real public changes count (B10).** "Publish changes" now compares what a visitor would actually get: the
  public fields, the presentation that reaches the page, and the sections it shows (`A.publicKey`,
  `public-view.js`). Hiding, moving or re-laying-out a private section (Stats, Gallery…) no longer asks you to
  publish. **Your side: note.** Your draft/published comparison for "unpublished changes" should ignore
  private-only design keys the same way.
- **A first name is required on every publish (B04).** It was checked only the first time. Now "Publish changes"
  is disabled too when the name is empty, with "Add your first name to publish. **Add it**", which jumps to the
  field. **Your side: note.** The publish action should enforce it on both paths.
- **Your link name survives "See it as a visitor" (B05).** The typed name is kept (in memory) until you publish
  or close the Studio. **Your side: none.**
- **The share dialog's order (T07):**
  - **Just published:** the title takes focus (no jump to the bottom), then the link and Copy, then Done, then
    "More ways to share" (preview, QR, story, sheet).
  - **With changes waiting:** Publish changes comes first, then a labeled "Your live page, without these
    changes" with its link and share kit.

  **Your side: none.**
- **Unpublish asks first (T08).** It moved away from Done to an "Unpublish this page…" link at the bottom. The
  confirmation says the link and QR code stop working and that saved images and PDFs remain; "Keep it live" has
  focus. **Your side: none.**
- **The real publish date (T23).** The printed sheet's "Updated …" is the publish date, not the print date.
  Visitor view uses the live page's publish date when nothing is waiting, otherwise today's. With changes
  waiting, it says "Public preview, with changes you haven't published yet". **Your side: note.** This is the
  `published_at` in the public read (04 §8).

## Studio editing

- **Phone visitor view gets the whole screen (B06).** The Phone / Computer switch covered the page's main button.
  It now has its own strip above the page, and the tools sheet slides fully away; Edit brings it back where it
  was. **Your side: none.**
- **Height is never guessed (B07).** Picking inches first used to store 5 ft. Now the fields are "Height: feet"
  and "Inches", Inches stays disabled until feet are chosen, and clearing feet clears the height. **Your side:
  none** (`heightIn` as before).
- **Calm and Off both skip the opening (B08).** I'd planned a still fade for Calm, but the openings are
  choreographed per look, so skipping it is simpler and keeps the promise. Calm = things fade, nothing moves
  (including tapped-open details); Off = nothing moves at all. The Studio says why the opening switch is off.
  **Your side: none** (`design.motion` and `design.intro` as before).
- **A failed save is readable everywhere (T04).** On phones and tablets the status was only a colored dot. A
  failure now reads "Not saved", a message explains it ("Keep this tab open: we'll keep trying"), and the Studio
  retries every 5 seconds. **Your side: note.** Your autosave states (saving, saved, failed) map onto this. The
  5-second retry is **prototype-only**: it's safe here because the lab saves to the browser. As CFul pointed out
  (2026-12-15), the product's autosave must first check whether an uncertain previous save went through before
  retrying, never re-send blindly. CFul's side handles that when connecting the save-status UI.
- **Film editor says what publishes (T06).** "Your first video with a working link leads. Published pages list
  your videos for now; posters and the Reel layout are just for your preview until they're approved." **Your
  side: none.**
- **Setup wording (T19).** The first question is now "What level do you compete at?" ("It picks the right
  questions for you, and stays private"); it was "Where do you play?". The age step now says "For now you need to
  be 18 or older to make a page. We don't save your date of birth." **Your side: note.** If you agree, use the
  same age-step wording in `/get-started`, since the Studio copied the product's wording there.

## Athlete page details

- **The sport is always named (T11).** Portrait's placard and Highlight's cover line now lead with the sport. A
  position alone ("Center", "Contemporary") couldn't say which. **Your side: none.**
- **A tap during the opening is never lost (T17).** Taps and keys while fonts were still loading used to be
  missed, so a coach's first tap was spent on the opening. They now skip it immediately. **Your side: none.**
- **Share images fit any name (T24).** The link (up to 30 characters) shrinks to always fit whole on one line, and
  a long name shrinks until it fits, on both the 1200×630 preview and the 1080×1920 story. Cards now say "Weight
  (lb)" (P06). **Your side: note.** Your server-rendered images need the same fitting.

## Homepage

(From 2026-12-15 the Studio session also owns the homepage.)

- **Reduced motion shows every setup step (B09).** With "reduce motion" on, the walkthrough jumped to step 4 and
  hid steps 1–3 on phones. It's now a still list of all four. The claim field's typing demo no longer restarts
  for reduced-motion visitors. **Your side: none.**
- **FAQ answers work with screen readers (T26).** Each answer is tied to its question (`aria-controls`), and
  while closed it's out of the reading order (`inert`), not just clipped. **Your side: none.**
- **The phone Menu button is 44px tall (T16).** **Your side: none.**
- **The FAQ doesn't promise launch features (T01, part).** FAQ 01 no longer says "your stats". FAQ 05 now says
  what a published page shows: name, sport and position, class, hometown, height and weight, bio, cover photo
  and film links. Everything else, like stats and contact details, stays private for now. **Your side: note.**
  This is your 18-field public read in plain words; if stats go public at launch, FAQ 01 and 05 change back.

## Docs and tests

- **New test, `check-visibility`** (now in the suite). In all five looks it checks:
  - film rows without a working link never reach a visitor (B02);
  - hidden sections stay off the printed sheet (B01);
  - a missing surname is never "Name" (B03);
  - hiding or moving a private section isn't a public change, but hiding a public one is (B10).
- **`ASTRA-BRIEF.md`:** "no device bezels" now reads "no *Apple* device bezels". The generic phone frame is
  approved. My earlier wording caused finding T18.
