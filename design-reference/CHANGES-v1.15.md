# v1.15: everything public, the new Film, photos anywhere

## Everything an athlete adds is public

Agreed by both founders on 2026-12-28, for the 18+ pilot. **The rule: if you add it, it's public, and hiding a section hides everything you typed in it, everywhere** (the section, the cover, cards, the share image, the printed sheet and the public data itself).

| | |
| --- | --- |
| **Now public** | School or team, class or year, number, headline, photo description, stats, results, milestones, their own section, GPA and major, sport details, recruiting status, commitment, profile links, socials, NIL |
| **Never public** | How to reach them: the Contact box and the NIL inquiries box. A message button comes later. Edit does not show them on the page either |
| **Not yet** | The gallery and pictures on videos, until those photos get the cover's checks |
| **Minors** | Still the reduced version from before: none of what was added, no city, height or weight, last initial only |

- **The publish review shows the real words and numbers going public**, one row for each thing. For a page that is already live it lists only what is new, changed or removed.
- It warns when an email address or phone number was typed into something public.
- What is not public yet says **Not public yet** (was "Private"), and has no eye: the eye now always means "on your public page". That is only the gallery today.
- **Preview says what it leaves out and why.** A line above the page on computers; on phones a short message, and "What's missing?" to read it again.

**For the port (this needs your review; the lab only shows how it should behave):**

- `src/public-view.js` is the whole list: `FIRST_FIELDS` (your 18 columns today), `ADULT_FIELDS` (added), `CONTACT_FIELDS` (never). `A.HIDES` in `src/profile.js` says which fields each section's eye takes away.
- `commit_publication` leaves these fields in the draft on purpose, and blanks a hidden Story, Film, and height and weight. The rule above means copying the added fields, and blanking **all** of a hidden section's fields, on the server. New: hiding Details now also takes the hometown and socials off.
- A new column must be public, contact or a photo on purpose: `tools/check-visibility.js` fails if a field has no decision.
- Keep the review built from the same public copy that gets published, never from the draft.

## Film: one new design, "Signature"

Astra's Refined Signature, chosen by Willy, replaces every Film layout in all five looks, the cinema Reel included. The first video sits on artwork made from the athlete's own initials, drawn differently in each look; the rest are listed with it. **The motionin Reel code is gone** (`filmReel`, `setupReel` and its styles), so nothing in Film pins or takes over the scroll. Folio still uses motionin.

- **It needs no pictures.** A published page has only titles and links, and that is the complete design, not a fallback.
- **One link per video**, to exactly the address the athlete saved. Rows that do not play are never on a public page, and with none that plays there is no section, menu entry or Watch button.
- **The artwork uses only the name the page may show.** Under 18 that is the first name and last initial, in the artwork too.
- It arrives once, in under a second, and the link works from the start. Phones and Calm get a short version, Off and reduced motion none.
- An older page saved with a film layout (`list`, `reel`) simply gets this one. Nothing is rewritten, and the Layout choice under Film is gone from the Studio.

**Compared with Astra's reference:** all 400 measured boxes (20 in each look at 1440, 820, 390 and 320) had the same place, size, font and color before our changes. These are ours, on purpose:

| | |
| --- | --- |
| Font pairings | Each pairing's own weight, style and size step applies. Astra drew one pairing per look |
| Wide or single initials | MW shrinks to stay inside; one name alone sits in the middle |
| Long names | Cut with "…" instead of running under the initials |
| Portrait | The gold foil becomes the athlete's color when they pick one |
| Two videos | The first lies across and the second runs under it, so the right side is not empty |
| The entrance on wide screens | Laurels grow, outlines fan out, stripes come down, orbits turn. Astra had one small slide for all |
| Small phones | The play button sits higher, clear of the name |
| Links elsewhere | "Open video", not "Watch on Video" |
| While editing | A row still missing its link shows below the ones that play, with "Add a link to make it play" |
| The invented examples | They have titles and no links, so each video says "Example video" |

**For the port:** no new saved fields. `film()`, `filmClips()` and `filmPrint()` in `src/render.js`, `src/site/signature.css`, and `mountSignature()` in `src/site/site.js`. `opts.example` is for our invented athletes only: never set it for a real page. `layout.film` can stay in your contract; nothing reads it now.

Test: `tools/film.js`.

## Drop or paste a photo anywhere

From CFul's feedback. `src/studio/drops.js` decides where a photo goes, for the page, the tools and paste alike.

- **On the page:** the spot under the photo lights up and says what letting go will do. The cover replaces the cover; a gallery photo is swapped and keeps its caption; the Gallery takes several at once; a video gets its picture. Anywhere else goes to the cover if there is none, or else to the Gallery.
- **In the tools:** any section row, any video in Film, or anywhere on an open section.
- **Paste** a copied photo or screenshot into the open section. Text still pastes as text.
- A picture still on a website, or a file that is not a photo, says what to do instead.
- Everything can be undone.

Fixed on the way: a photo dropped on the page preview was not caught. A new picture for a video no longer keeps the old picture's focus point.

**For the port:** no new saved fields. Uploads go through the same path as the buttons (`toCover`, `toGallery`, `swapGallery`, `toPoster` in `editors.js`), so your checks on an upload apply to all of them. Keep the drop handlers on the preview frame, in Preview too.

Test: `tools/studio-drops.js`.

## Photos fit themselves

From CFul's feedback. When a photo is added, by any button, drop or paste, `src/photo-fit.js` finds what stands out from its background and sets the focus point, so the crops on a phone, a laptop and in the gallery keep the athlete in.

- It does not look for faces: helmets, backs and silhouettes have none, and nothing depends on skin color. It runs in the browser, downloads nothing, and no photo leaves the device for it.
- On our 51 example photos the athlete is in every crop in **45**, against 40 at the old fixed point. It is a good first guess, not a promise.
- It runs once, when the photo is added. **A point the athlete chose is never moved.** "Fit it for me" brings the found point back.
- Still to do: gallery layouts that follow each photo's own shape. That can wait until the gallery is public.

**For the port:** no new saved fields. It fills `heroPhotoPositionX` and `heroPhotoPositionY` (and `x`, `y` on gallery photos). Run it in the browser on the re-encoded photo, before the first save.

Test: `tools/studio-fit.js`, which scores it on our photos.

## From a break-it sweep: as an AI, an editor, an athlete, a little kid and a stranger

- **An answer the athlete took back no longer goes out in the public data.** Boxes keep what was typed when they change level or sport, go from "Committed" back to "Not saying", or turn NIL off. The page hid those, the data did not. `onlyShown` in `public-view.js` now leaves them out. **Do the same on the server:** `commit_publication` should copy only what applies.
- An empty new row (a stat with no number yet) no longer counts as a change to publish.
- The email and phone warning no longer goes off for seasons ("2023 2024 2025") or race times. It sits above the list, and Publish stays in view while the list scrolls.
- A photo dropped together with other files is used. A full gallery says so instead of offering to add.
- The homepage's headline and button show even when scripts do not load.
- **Homepage copy now matches the new rule** (FAQ 05, the example note, "Back at practice"), and more of the examples' parts lost "Coming soon". **Put these lines live only together with the server change**, not before.
- The public example says what it is in plain words, and its label folds away instead of covering a stat.

Held up: code typed into every box, 700 broken profiles, a poisoned file, an 81-megapixel photo, contact leaks into any page, card or image, undo chains, races between drops, and about 7,000 random taps and keys.

## Small fix

The computer and phone icons in the top bar sat 2px right of the middle of their button (`.seg.seg-icons` in `studio.css`).

The homepage's phone walkthrough was retaken, so it shows the new labels and the new Film.
