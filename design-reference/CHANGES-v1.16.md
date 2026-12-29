# v1.16: the Album gallery, a new footer, one logo

## The Gallery is now an Album

Astra's design, picked by Willy. The athlete's photos lie on the page as layered prints, the first one in front. Visitors flip through
them with the arrows or a swipe, and open any photo to see all of it. It has its own version in each of the five looks.

- **Two choices instead of four.** *Album* is the Gallery in every look. *Folio* stays as the other choice (three or more photos).
  *Strip*, *Feature* and each look's old grid are gone. A page saved with one of them opens as an Album; nothing is lost.
- **Up to four prints on a computer, three on a phone.** "View all" shows when there are more photos than prints, and the arrows show
  from three photos up.
- **The page never moves by itself.** The prints arrive once, and flipping through them never changes the page's height.

### What we changed from Astra's version

- **Tall photos stand up.** Astra's front print was always wide, so a tall phone photo lost more than half of itself, often the head.
  The front print now takes the photo's own shape. The small ones do too, when they're tall.
- **Photo numbers use the athlete's color** and are kept readable on the paper. In Portrait and Prospect they were a fixed brown and blue.
- **Other fonts and dark palettes** are supported, and small text is never under 11px.
- **In the Studio, every photo can be reached.** Only the prints in front are on the page, so working on photo 6 in the tools brings it
  onto the page, and it stays there while you edit.
- **Without JavaScript** the photos show in a plain grid.
- Mosaic, Astra's other design, is not included.

### For the port

- No new saved fields. `design.layout.gallery` is `''` (Album) or `'folio'`; `normalizeProfile` turns anything else into `''`.
- New files: `src/site/album.css` and `src/site/album.js`, loaded only on pages that show it. The photos wait in an inert `<template>`.
- **Still not public.** `public-view.js` is unchanged: a published page has nothing of the Gallery until the photos get the cover's checks.
- A photo's shape is read when it loads. If the server saves width and height with each upload, use those instead.
- Test: `tools/album.js`, at four sizes.

**Not tested:** a real iPhone or Android phone, Safari, a screen reader.

## The homepage has a new footer

Astra's "Refined, final" (`explorations/astra-footer`), approved by Willy. Quiet on purpose: the big claim line right above it is the
page's last loud moment. 298px high on a computer (it was 507), 354px on a phone, where the page links now show too.

- **The typed link name goes along.** Type a name at "Claim it", press *Create your Athlesite* in the footer, and the setup opens with
  it. Empty, taken, reserved or too short names are left out, by the same rule as Claim it.
- **The logo catches the light once,** with the login's timing. With reduced motion it's simply there.
- Every link is at least 44 by 44 pixels, and Tab follows the order they're read.
- **Changed from Astra's version:** the top bar turns dark as soon as it touches the black section (the shorter footer can stop the
  page right there), buttons answer a press, and the logo pictures load when someone gets near.

For the port: one HTML block, its styles, and one script, all in `homepage-v2/index.html`. It needs `slugify` and `slugProblem` from the
claim form. Test: `tools/homepage-footer.js`, at four sizes.

## The homepage walkthrough shows what athletes really get

Checked screen by screen against the Studio, then retaken (`tools/how-shots.js`).

- **Wrong in the Studio itself:** the first setup question said an athlete's level "stays private". Since v1.15 it's public, and so is the
  class year picked on the same screen. The sentence no longer says so. **Your side: the same wording, if you ported it.**
- **Wrong only in the pictures:** Jordan's videos had no links, so his film read "No public links yet" and "Example video", and some
  buttons looked hovered, which a phone never shows.
- The picture tool now stops with a problem if his film goes wrong again.
- **Shorter (Willy):** he picks one look, once, then taps Publish from the same screen. Trying on other looks and hiding Details are gone.
- **New at the end of Create:** his name fills the screen, then "This is your page, Jordan."
  Create now gets the largest share of the section's scroll, so a mouse wheel can't jump past them.

## One logo everywhere, and sharp

The official mark is the brushed-metal A. The login page and the share images (the link preview and the story) used a simplified
redraw of it; they have the real one now.

- **New files, in both `assets/brand` folders:** `athlesite-mark-metal-on-dark.webp` and `-on-light.webp` (640 wide; the same metal, with a
  slightly darker rim for light backgrounds), and the lettering as shapes, `athlesite-wordmark-on-dark.svg` and `-on-light.svg`.
- **Why new files:** the old ones were small pictures enlarged about eight times and cut out for black. On white they had a jagged dark
  fringe, and the black lettering was visibly blocky. The metal is still the original's; only the edges were redrawn.
- The tab and home screen icons are made from the same mark. Share images use the official lettering instead of typed text.
- No longer used, please don't pick them up: `athlesite-mark-on-light.svg`, `athlesite-mark-on-dark.svg`, `athlesite-micromark-on-dark.svg`,
  and the old `.png` and `-360.webp` / `-1200.webp` files.
- **Your side:** `src/components/ui/Logo.tsx` in the product still draws an older, different A.
