# design-v1.9: phone-first (for CFul)

Your phone test (Dec 17) was right: the phone got the desktop design squeezed down. v1.9 gives phones their
own layout where they need one. **Desktop is unchanged.** Design-only: no schema, RLS, Storage, auth, env or
contract changes, and no new saved fields or settings.

It combines Astra's Mobile 03 (structure), Mobile 04 (homepage, glass menu) and Mobile 05 (the dock), plus
the fixes from Astra's review of Willy's screen recording, all built on the real renderer and the 18 examples.

## 1. Fixes from the phone recording (Astra Round 3b)

- The homepage header gets its own dark bar over the black Claim section and footer (it sat on top of "Claim it").
- The Highlight opening: a swipe during it no longer leaves the name hanging and snapping into place.
- Setup and login keep the form above the on-screen keyboard; questions cross over with no blank frame.
- "See the full page" after a homepage preview skips the opening it just played.
- Places like "2nd" no longer count up through "0nd".
- Brighter address and small print on Claim; stronger shade behind the hero copy over the towel.
- Date of birth on one row; touch wording on touch screens ("Swipe to browse · Tap to open").

## 2. Homepage on phones

- **Nothing pins while you scroll, and the page is 4.7 screens instead of 10.8** (it had three pinned stretches).
  After the first preview Willy said it was still too long, so phones also get tighter section spacing, "Why
  make one" as its headline and one paragraph (the three steps are desktop only), the FAQ as just the questions,
  and a footer without the link lists the Menu already has.
- The hero is one screen; "Your sport. Your story. Your website." stays.
- **Examples:** all 18, filtered by look (this replaces "One athlete. Five looks." on phones), in a row you
  swipe. **Tapping one opens the real page full screen** with "‹ Examples" and "Start with this style" (no more
  phone inside the phone).
- **How it works:** four cards you swipe (the desktop walkthrough's 22 screenshots no longer load on phones).
- "Why make one" drops its example card on phones (the examples row already shows real pages).

## 3. Studio on phones

- **A dock instead of the bottom sheet:** My page · Design · **your own cover** (a live thumbnail of the public
  cover). The pill that marks the tab moves on a real spring (interruptible, stretches as it moves); tapping
  your cover grows the page out of it. The dock tucks away while scrolling and in Preview.
- **My page** fills the screen: your public cover, name, look and address ("Goes live when you publish"), the
  next step, then your sections (Private labels as before). A section opens full screen with its own Back.
- **Design** fills the screen: your five covers with your photo and name, then colors, type and the rest.
- **Preview** is your page as a visitor sees it, full screen (the Phone/Computer switch stays at the top).
- **After setup: the reveal.** Your new page full screen with its opening, then "This is your page, [name]",
  "Make it yours" → My page.
- Gone on phones: Peek/Split/Full, the drag handle, "Jump to", and tapping the page to edit (that stays on
  computers). Calm, Off and reduced motion: everything just changes.

**Port:** the dock's spring is in `studio-v1/src/studio/app.js` (an exact damped spring, so it's the same at
60Hz and 120Hz; the pill is moved by transforms only). Worth copying as is.

## 4. Athlete pages on phones

- **One signature entrance** (the opening, as the athlete chose), then natural scrolling: below the cover,
  sections fade in quickly and start just before they arrive (never a blank screen if you jump), with no
  scroll-linked moments and no pinned film reel.
- **The Menu is frosted** (Mobile 04's glass): the page stays visible, blurred, behind the numbered sections
  in the look's own type. Solid with reduced transparency.

## Still needs a real phone

Willy and you on iPhone and Android: the dock's spring (more or less bounce), the keyboard in setup, the
Highlight opening with a swipe, and scrolling feel. Headless tests can't judge those.
