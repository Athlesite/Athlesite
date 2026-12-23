# design-v1.11: the white top bar, five looks on any example, and a full bug sweep (for CFul)

No new saved fields, settings or contract changes since v1.10. Match the design allow-list to v1.10.

This replaces the two preview zips Willy sent on 2026-12-22. Please don't use those: they still have the bugs in §4.

## 1. Studio: a white top bar

- Name and save status on the left; Edit / Preview and the size icons centered, and they don't move as the page or
  status changes; Play the opening only in Preview. Readable save status and a clearer logo on phones.
- Setup and login use the same bar. The homepage's How it works pictures are retaken with it.

## 2. Homepage: any example in all five looks

- Open any of the eighteen athletes, then switch their page between all five looks, on laptop and phone. The words,
  photos and layout choices stay; the look brings its own colors, fonts and cover, the same rule as the Studio.
- **Start with [look]** opens setup in the look being shown. Back never steps through looks. The next athlete opens
  in their own look.
- After CFul's review: a clear label ("Try all five looks"), brighter buttons, and a light that runs across them once
  or twice, never again after one is pressed. On phones the "fictional example / what publishing shows" note moved
  behind **Fictional example ⓘ** in the top bar, so the athlete's page gets the room.

## 3. Three moments of motion

- **Going live** (`publish.js` `arrive`): the sheet moves to its new size, the cover rises into place, then the link
  and buttons follow. Under a second; every button works from the first frame.
- **Phones: an example opens from its card.** The tapped card grows into the page and flies back when it closes;
  closing halfway turns it round from where it is. The page loads after the card lands.
- **Undo and Redo show what came back** (`app.js` `timeTravel`, `preview.js` `showRestored`): the page goes to it and
  outlines it for a moment. On phones, where the tools cover the page, a short note names it ("Undone: stats").
- Reduced motion turns off the first two. Motion Calm and Off also turn off the first.

## 4. Bugs fixed

### Worth checking in the connected Studio

- **What's published is what was reviewed.** With Publish open on one athlete, another tab opening a different page
  used to publish *that* page at the first one's link. Now a different page closes the sheet and forgets the link
  typed, and a change to the same page redraws the review and says so. Connected version: send `begin_publication`
  the revisions from when the review opened, never the latest at the press; on a mismatch, review again.
- **Opening a file never costs the draft.** Through setup, or while looking at an example, it replaced the athlete's
  own draft with no way back. Undo now returns their own page (`store.js` `ownPage`), never the example.
- **Another tab never deletes a photo that Undo can still bring back.** Unused photos were cleared whenever any
  Studio tab opened. Now only when no other tab is open (`photos.js` `cleanup`). Connected version: don't delete a
  draft photo the moment it's replaced or removed.
- **The link isn't an undo step** (`store.js` `setSlug`). Undo right after publishing brought the old one back, so the
  saved and live links disagreed.
- **A jersey number never shows in a sport without one** (`render.js` `cleanData`, `firstrun.js`). It stays saved, in
  case they switch back.

### The rest

- The example viewer could lose its background and words. Chrome sometimes kept an inherited `visibility: hidden`
  after the viewer reopened; it now opens with `display`. Two more ways to leave it half-faded or without its page
  (a look pressed during a step to the next athlete; the window resized while it opens) are fixed too.
- Very long names: Highlight's one-line cover name takes two lines when it would shrink past reading size, and section
  titles that hold a name ("Work with …") shrink to fit (`site.js` `fitNames`, `fitTitles`).
- Phones: after a tap on the cover button, the dock tucks away while scrolling again (it covered the footer links).
- Homepage menu: closes when keyboard focus moves past it into the page.
- Setup: the chosen level, year and sport are announced as selected (`aria-pressed`).
- Redo names the section that was moved, not its neighbor.
- Phone example cards: last names are full size again. Highlight falls back to its Sideline cover when a page brings
  another look's cover id.

## 5. Tests

- New: `studio-sweep` (every finding of the 2026-12-22 sweep, replayed, with two real tabs where it took two),
  `studio-moments`, `studio-bar`, `homepage-looks`, `homepage-fly`, `homepage-abuse`.
- The looks test now checks that the athlete's page is really painted; it used to pass on a blank one. The runner
  fails on an unknown test name, on a test that ends with an error, and on any spacing problem except the one known.

## Not changed

- Setup after a reload restarts at date of birth, Terms and Privacy are placeholders, and no example has a working
  film link yet.
- Not tried on a physical phone since v1.9.
