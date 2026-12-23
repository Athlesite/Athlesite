# design-v1.12: the new login, a link that stays yours, and hidden means hidden (for CFul)

No new saved fields or settings since v1.10. Match the design allow-list to v1.10. Two rules below (§2, §3) are the
ones both founders agreed on 2026-12-22 while reviewing your publishing PR (Athlesite/Athlesite#54).

## 1. The returning athlete's login

`studio-v1/studio.html?login=1`, where every "Log in" on the homepage goes. The approved V6 "Reflection" design: the
silver A, "Welcome *back.*", one field, one button. Email, then an 8-digit code, then "You're *signed in.*" and Open
Studio.

- **Files:** `src/studio/login.js`, `src/studio/login.css`, `assets/login/` (Geist, Geist Mono and Instrument Serif
  Italic, with their OFL notices). It sits in its own shadow root inside the setup's dialog, so neither its styles nor
  the Studio's can reach the other. The old login is gone from `firstrun.js`; the setup's own account screens are
  unchanged.
- **The code** is one real text field (paste, autofill, selection, screen readers), drawn as eight boxes. It checks
  itself after the eighth digit, once.
- **Screens:** bad email, sending, wrong code (selected, to type over), a 30-second wait before another code, expired
  after ten minutes, signed in, and "There's no page on this device *yet.*"
- **Motion:** the reflection and the ink run once, together, on arrival. Never again for an error, a resend or Change
  email. Off with reduced motion.
- **Phones:** the layout follows the space above the keyboard (`visualViewport`), because an iPhone's keyboard covers the
  page without resizing the window. Pinch zoom isn't mistaken for a keyboard.

**`DEMO` in `login.js` must never reach the product.** It holds a sample code (12345678) and made-up delays so the
screens can be tried. In the real app, every answer comes from your existing email-code sign-in: whether a code is
right, the resend wait, and the expiry. Keep the code length and masking your auth uses, and keep the answers identical
for known and unknown emails.

## 2. The link stays theirs after the first publish

- Before the first publish: "You can't change your link after you publish."
- After unpublishing, Publish shows the same link as text, not a field. This matches `slug:locked` in `04_publishing.sql`.
- A different athlete's page picks its own link, as before.

## 3. Hiding Details hides height and weight too

- They leave every look, cover and card, and the public data (`public-view.js`), not only the Details section. The draft
  keeps them. The Details editor and the Publish sheet both say so.
- In the product, blank them at commit when `hidden` contains `details`, like a hidden Film or Story.
- Only `hidden` hides. A section missing from a saved order is put back at the end and shows. So always save `order` as
  `null` or complete, or an athlete could see Film in Preview and lose it when they publish.

## 4. Tests

- New: `tools/studio-login.js`: keyboard only, paste, leading zero, too long, wrong, resend, expiry, no saved page,
  closing midway, keyboard covering the page, zoom, reduced motion, high contrast.
- `tools/studio-account.js` covers §2 and §3.

## Not checked yet

- A real iPhone or Android phone, code autofill from an email or text, and a screen reader.
- Not changed: setup after a reload restarts at date of birth, Terms and Privacy are placeholders, and no example has a
  working film link yet.
