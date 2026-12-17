# design-v1.8: Astra's Round 3 (for CFul)

Astra (GPT-6.3) made 12 changes in its own copy of v1.6. Claude reviewed each one: the screenshots, the code
diff, and a scan for web calls, storage and unescaped text (none). Willy approved 11 plus the headline choice.
All are applied on top of v1.7, with three fixes from Claude. Design-only: **no schema, RLS, Storage, auth, env
or contract changes, and no new saved fields or settings.**

**In short for the backend: nothing new to store.** Several items are good references when you port the Studio
and the public page (marked **Port**).

## Studio

- **A1 · One next step.** The Your page panel suggests one action based on what a visitor would actually see:
  choose your sport → add a film link (a title alone doesn't count) → write your intro → check Visitor view.
  The action opens the right section and puts the cursor in the right field. Hidden sections are skipped. It
  can be dismissed, never blocks Publish, and isn't saved (it resets per editing session). Claude's change:
  restyled from a colored side-stripe box into a plain row that matches the section rows. **Port:** the
  rules for "what counts as done" are in `panel.js` (look for the next-step logic).
- **A2 · What a visitor can see, where you edit.** Cover, Film, About and Details each summarize what's
  public. A film row without a valid link says "Needs a link to appear in public." Private fields in mixed
  groups are labelled Private. On private sections (Stats etc.) the eye switch now reads **"Show in Edit"**,
  with "This section stays private", so turning on Stats can't be mistaken for publishing it. The bio reminds
  athletes to leave out school names and contact details. The counts use the same public projection as
  before (`A.publicView`). **Port:** mirror this wording in the product editor.
- **A3 · Your own five covers.** Design opens with the athlete's own photo and name in all five looks
  (small public covers, no jersey number), not someone else's example. The style presets from the examples
  stay below.
- **A4 · Phone tools within reach.** The phone sheet has Peek / Split / Full buttons and a "Jump to" menu,
  so nobody has to drag (a tap alternative to dragging is also an accessibility requirement). Bigger touch
  targets on rows and the top bar. The top bar drops the small logo on phones to fit Edit, Visitor, File,
  Undo/Redo and Publish. "Draft saved" is hidden on the narrowest phones (375px and below); errors always
  show. Claude's change: restored the bar's side spacing (Astra's 7px made Edit and Publish touch the
  screen edges).

## Athlete pages

- **B1 · Five ways to open film.** Each look's film section now works with links only, no posters needed:
  - Cinematic: a large lead clip with a play disc, then a smaller queue.
  - Editorial: a numbered serif contents list.
  - Highlight: an indexed board on the team-color field.
  - Portrait: centered italic titles between fine rules.
  - Prospect: compact rows for scanning.

  Every row is one link, says where it goes ("Watch on Hudl ↗") and opens in a new tab. Empty or rejected
  links stay filtered as before. Claude's change: a separator (·, /, –) never starts a line in a film title.
- **B2 · Sparse pages.** When only a photo, a short bio and one film link are left, the page tightens its
  spacing so it reads as finished, not empty. Nothing is invented to fill space.
- **B3 · About and Details.** Per-look reading rhythm and fact layout (for example, Cinematic's Details
  become a two-column grid). CSS only.

## What athletes share

- **C1 · Share images.** The link preview (1200×630) shows the name large, in the look's own type, and the
  address in plain, readable text. The story image (1080×1920) leaves room at the top and bottom for app
  overlays. Same public fields as before.
- **C2 · The coach sheet.** Fixes a real bug: the old sheet printed the page's dark background as a thick
  black border, with text against the left edge. Now it's a white US Letter page: a small masthead, the
  photo, the name and measurements, a numbered film list (titles; clickable in a PDF), a short bio, **lines
  for coach notes**, and the QR code and address at the bottom. Still one page (tested with long names,
  eight links and a long bio). Trade-off: video addresses are no longer printed; the QR code leads back to
  them.

## Homepage

- **D1 · Shorter scroll.** The hero and the walkthrough take less scrolling. The header links to Five looks,
  and the walkthrough has Create / Personalize / Publish / Share buttons to jump to any step. Reduced motion
  still shows all steps. (The walkthrough frames still show the older Studio; Claude re-shoots them once this
  settles.)
- **D2 · New headline: "Your sport. Your story. Your website."** Your positioning line, chosen by Willy (it
  was Astra's pick and Claude's too). Supporting line: "Build a page with your photo, your bio and your film.
  Share one link with coaches, scouts and brands."
- **D3 · "Why make one": What happens after camp?** A new section: someone asks to see you play, you send one
  link, and the same link keeps working when you add new film. It sits next to Aaliyah's public example.
  Claude widened the lead line beyond recruiting ("A coach after camp, a scout after a meet, a sponsor after
  a big weekend") since launch is 18+ and includes pros. **Your call:** keep it, or keep it more general.
- **Footer.** Explore links (Five looks, 18 examples, How it works, Why make one) separate from account
  links (Create, Log in, FAQ). Social, legal, the fictional-examples note and Back to top stay.
