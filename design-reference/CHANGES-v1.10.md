# design-v1.10: the button system, and publishing that ends on your page (for CFul)

Willy found the Studio's buttons dated ("old school"). We measured buttons on current premium sites (Linear,
Vercel, Apple, Design Spells, Cal.com, Raycast, Whoop, Stripe, Gabriel Bortoleto's site), Claude and Astra each
mocked directions on the real Studio, and Willy chose to combine them. Lab-only so far; no new saved fields,
settings or contract changes.

## 1. One button system (Studio, and the homepage's two outlined buttons)

No gray outlines on anything you press. Hierarchy comes from fill:

| Level | Looks like | Used for |
|---|---|---|
| Primary, blue | Solid blue pill, a light top edge, soft shadow | The money moments only: Publish, Copy link |
| Primary, ink | Solid near-black pill, same light edge | Remix, Continue, Publish changes, Done-type steps |
| Secondary | Soft gray fill (ink at 5%), no border | Remix everything, See it as a visitor, Share, Done |
| Text | Ink, medium weight, no underline; a soft fill on hover | Keep looking, Not yet, Back to…, Unpublish… |

- **Choice rows** (Edit/Visitor, Motion, Photo, Link/Story/QR code): one borderless gray track with the existing
  dark sliding pill. Rows that wrap get softer corners instead of a full pill.
- **Look and font choices** (Astra's study): no card outline; the selected one is a soft gray row with a black
  check. The old blue ring and "Selected" text are gone.
- **Cards and rows** (Design card, next step, section rows, film rows, setup choices, menu): no border; they sit on
  a hairline shadow. Empty sections are a faint fill instead of a dashed outline.
- **Chips** (colors, positions, setup chips, Publish's "what visitors see"): soft fill; selected is solid ink.
- Values live in `studio.css` `:root`: `--fill`, `--fill-2`, `--fill-faint`, `--lit-ink`, `--lit-blue`, `--card`,
  `--card-hover`. Form fields keep their outlines (that's still the convention for typing).
- Homepage: the phone's Menu pill and the ghost buttons lose their outline the same way.

## 2. Publishing ends on your page, ready to send

After Publish (and after "Publish changes"), the sheet leads with the share image, then **Link · Story · QR code**
to switch what it shows (all real, from the published snapshot, never the draft), the address, then **Copy link**
(blue) beside **Share** (the phone's own share sheet; hidden where the browser has none; closing it says nothing).
"Save the story image" and "Download the QR code" sit under their previews; "Print a one-page sheet for coaches"
and "Unpublish this page…" are text below.

## 3. Trying looks

- **Back to [your look]** appears in Design once you've tried another look; one tap restores the look you came in
  with, its colors, fonts and cover included.
- **One undo per pick:** quick taps through looks, colors or fonts are separate undo steps (they used to merge).
- **Fixed:** using an example's style no longer changes your Motion setting (Calm / Off stayed yours on "Start
  with this style" but not on "Use this style"; found by Astra).

## 4. Your photo, your film and the dock (the connected journey)

- **Where your photo travels** (Cover editor): the real public page at phone and laptop size, each look's own
  layout and mirroring included, plus the real shared-link image, all from one focus point. Rebuilt a moment
  after you stop moving it.
- **See it on your page** (each Film row with a working link): shows the visitor's page and outlines that video.
  On a laptop the Film editor stays open beside it; on a phone it opens Preview and My page comes back to Film.
- **The dock hint**: "Tap your cover to see your page" appears once, after "Make it yours". No pulsing.
- Examples' buttons name the look: "Start with Editorial".
- The homepage's How it works pictures are re-shot with the dock, the new buttons and the new Publish screen
  (`tools/how-shots.js`, now at 2× pixels).

## 5. Astra's full review (22 findings)

Fixed, each checked by `tools/studio-safety.js` or the existing tests:

- **Share sends only the published page.** Its title came from the draft (an unpublished name could leak).
- **Visitor shows nothing private, not even for a moment.** The editing page is hidden the instant Visitor is
  chosen; the visitor's page appears when ready. A render that fails leaves the view empty, never the old page.
- **Names starting with an emoji render.** Initials take a whole character, preferring a letter ("🏀Alex" → A).
- **A different page is never live at the last page's link.** Every draft has a page ID, saved with it and kept
  with every undo step. Opening a file, making a page, an example, another tab importing a different athlete, or
  Undo back past an import all change the page, and Publish forgets the old live link. (Astra found the last two
  paths on a retest; both are in `tools/studio-safety.js`.) Mirror this as page ownership in the connected Studio.
- **Two tabs can't overwrite each other.** Every save carries a revision. With nothing unsaved, a tab takes the
  other tab's newer save; with unsaved edits it pauses and asks ("Your page changed in another tab"). Mirror this
  with a revision check on connected saves.
- **Examples never replace your draft.** They save to a scratch copy that belongs to that tab only, so two
  example tabs can't replace each other either. Opening a file or making a page switches back to your own draft
  and drops the example from the address.
- **A double click on Publish** no longer lands on Unpublish in the next screen.
- Phones: the page under the full-screen tools is out of the Tab order. Publish previews refit on rotation.
  With changes waiting, the share card says **"Live now · [published name]"** (the live name, even if the draft
  is renamed). Copy failing selects your link and says so; a Share that fails (not cancelled) says so. "Publish changes" is
  ink again (blue: first Publish and Copy link). "Back to [look]" also works by tapping the starting look's card.
  Forced colors keep selections visible. 44px touch targets for the share choices, text actions, Done, close,
  the homepage logo and athlete initials. Long names wrap. Escape inside a homepage example closes it. Example
  cards' photos load when near the screen (phones were loading the hidden desktop wheel). Motion Off: no sheet
  animation in Publish; the athlete page's Menu follows Calm and Off (and slides instead of a clip-path sweep).

**Not changed, for the founders:**

- **Setup after a reload** restarts at date of birth. Resuming safely depends on the verified account (CFul).
- **Terms and Privacy** are placeholder pages; real signup needs the real documents.
- **Very long names on covers** wrap and stay readable but get small; a separate composition for long names is a
  design follow-up.
- The choice rows' sliding pill still animates its width (since v1.0). Moving it to transform-only is a
  follow-up for the motion pass.
