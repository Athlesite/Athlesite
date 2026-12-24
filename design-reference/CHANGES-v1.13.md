# design-v1.13: a full sweep of the latest version, 22 bugs fixed (for CFul)

No new saved fields or settings since v1.10. Match the design allow-list to v1.10. Fixes only: nothing looks different
unless it was broken.

## 1. Worth checking in the connected Studio

- **A photo belongs to the page it was picked for.** Reading and shrinking a photo takes a moment. If another athlete's
  page opened meanwhile, the photo landed on that page. It's now dropped, with a message. Check the page (draft id) again
  after the upload finishes, before saving its path.
- **A poster belongs to the video it was picked for,** not to the row number: rows can be moved or removed meanwhile.
- **The last pick wins** when two cover photos, or two page files, are chosen quickly. The slower one used to win.
- **A photo that can't be used says why, everywhere.** Setup, Gallery and Film said nothing at all: an iPhone HEIC photo in
  Chrome on Windows just did nothing. No room on the device, and a file that isn't a photo, have their own messages.
- **Text is made safe before it's shown** (`profile.js` `normalizeProfile`): half an emoji, left by cutting a name at its
  limit, stopped the whole page from rendering. Your database refuses those and NUL characters, so clean them before
  saving instead of showing the athlete an error. Text is capped at your limits (500, and 5,000 for the bio).

## 2. Found by using it as an athlete, then as a visitor

- **Stray spaces** at the ends of what's typed (phone keyboards add them) never reach a page: "columbus , Ohio".
  `A.tidy` trims what's shown and published; the Studio's boxes keep what was typed. Trim in your publish step too.
- **Line breaks in a bio stay.** Bullet points typed one per line used to run together in one lump.
- **A pasted message with one link in it** ("Check out my film! https://...") pastes as just the link. Your link rule is
  unchanged.
- **A phone number in Contact** is told what works instead. It used to say "Paste the whole link".
- **A photo that doesn't load** (weak signal) leaves its space quiet instead of a broken-image icon with the name typed
  over the cover. It's tried twice more.
- **At 200% zoom on a phone,** Film no longer runs off the edge of the top bar.
- Name boxes ask phones for capital letters.

**For you to decide:** if a phone reloads the page while someone is off reading the emailed code, the lab's setup starts
over from the date of birth. In the real app, please bring them back to the code step.

## 3. The rest

- Gallery and Film: the "What stays in frame" previews are small again (broken since v1.10), and the tools no longer slide
  sideways. The gallery stops at 24 photos and says so.
- Any custom color: words on buttons now always reach 4.5:1 (some mid-tone colors fell to 3.9:1).
- Remix leaves "Darken the photo" as the athlete set it.
- Long NIL tags, and very long names in Editorial's footer, no longer make a page slide sideways on a phone.
- Homepage: the logo keeps its shape on 320px phones, and the header fits a folded phone (280px).
- An odd address (`?ex=constructor`) or a damaged page file no longer breaks the Studio. A damaged saved page opens the
  setup without showing the editor first.

## 4. Tests

- New: `tools/people.js` replays section 2, and opens each look with its fonts blocked.
- New: `tools/studio-hardening.js` replays the rest: about 2,200 odd values, one at a time, through the page and the card;
  late and unreadable photos; colors; remixes. `tools/homepage-cta.js` checks the small-phone header.

## Not checked yet

- A real iPhone or Android phone, and a screen reader.
