# Local publishing rehearsal

Draft → save → review → begin → publisher → commit → page in the athlete's design, all on one computer.

**Unaccepted and not deployable.** No hosted project was contacted, publishing is switched on only inside the local
lab's in-memory database, and the public release stays off. Built on `5c54318` (Studio) and `2bd7a09` (PR #54).

**This branch holds the backend half only.** The rehearsal was run on `claude/publish-rehearsal` at `e6d36ae`. What is said below about the
Studio, the browser and the looks was found there and cannot be repeated here. What was taken from it: [`publisher-backend-manifest.md`](publisher-backend-manifest.md).

## What was added

| Part | Where |
| --- | --- |
| Combined public read: 18 columns, design and revision in one snapshot | `db/m3/` (its README lists what to decide and review) |
| Reader that refuses anything incomplete, and reads again if the photo has moved on | `src/lib/published-page.ts` |
| Publisher program and photo cleanup, local only | [`services/publisher`](../../services/publisher/README.md), `db/m1/09_photo_cleanup.sql`. It replaced the simulated publisher (last in `0b1b947`), which the recovery review names |
| Local backend: sign-in, data and storage of one computer | `scripts/studio-lab/local-backend.mjs`, `scripts/publisher/local-platform.mjs` |
| Review connected to begin, outcome, check again and unpublish | Studio, not in this branch |
| Visitor page, development and this computer only | Studio, not in this branch |

The real `/[slug]` route is unchanged.

## What the rehearsal found

1. **A publisher could not ask what became of its attempt.** Proposed since: `db/m1/08_publication_status.sql`. The publisher
   uses it, as a role with nine functions and no table of ours. Needs the founders' approval with the publisher's role.
2. **Refused attempts can leave a copied photo behind** in the published bucket. Cleanup for them is built since, and
   off: how long photos are kept is not decided ([options](photo-retention-options.md)). A deployed publisher needs it, or refused copies pile up.
3. **The photo link is outside the snapshot.** It is signed in a second call, so a reader must be able to read again.
4. **The jersey number is never published.** It has no stored field.
5. **The film Reel layout shows as a list** on a published page.
6. **The dialog's words are placeholders** for Willy to write.

## Known visual limit

Surname tested: "Wolfeschlegelsteinhausenbergerdorffwelche" (41 letters, unbroken), real fonts, Editorial's and
Portrait's covers with each of their type choices. No page scrolls sideways.

| Look and cover | 390px | 360px |
| --- | --- | --- |
| Portrait, centred cover, all three type choices | cut off by 195 to 232px | cut off by 210 to 247px |
| Editorial, split and photo covers, "warm" type | fits | cut off by 6px |
| The other combinations | fits | fits |

If the web fonts do not load, the wider substitute fonts cut the name in more of these combinations, by up to 74px outside
the centred cover. Left as it is: the approved design files are not changed here.

## Between this and the first invited adult athlete

**Missing code**
- The publisher program exists and runs locally only. It limits what it does at once. Hosting it, its
  credential, and limits by address in front of it do not exist. It takes local keys only, so a hosted test needs a reviewed change of `config.mts`.
- Cleanup of unused **private draft** photos.
- A production Studio route: today the Studio exists only in development. Setup and sign-in screens go with it.
- The real public page on the combined read and the approved designs.

**Security acceptance not complete**
- PR #54: last verdict REVISE with two low points, corrected on this branch only.
- `07`, `08` and M3: reviewed twice, REVISE (`publishing-recovery-review.md`). The last corrections were tested here and **have not been
  independently reviewed**.
- `09`, the publisher program and its local role and policies: one review by Claude, ten findings, corrected and tested here. **Codex has given no
  verdict**: its provider's safety filter stopped the review. A second check by Claude closed three of the four corrections it looked at. The fourth,
  the check of the publisher's rights at start, was corrected afterwards, and a third check by Claude found no material gap left; what it leaves out on purpose is in `services/publisher/README.md`.
- Hosted gates H1-D, H1, H3, H4 and H5 have not run.

**Hosted infrastructure**
- Publisher role and credential (gate H0-15), the two photo buckets and their policies, and the migrations themselves.

**Founder decisions**
- The publisher credential; accepting PR #54; I8 and the public `version` for M3; the publisher's `publication_status`; how long replaced, unpublished and withdrawn photos are
  kept (it also decides how long an old signed link still works);
  `publication_lifetime` (15 minutes is provisional); correcting usernames; Terms and Privacy text.

**Optional, visual**
- The long-surname limit, a published jersey number, the Reel layout, the dialog's final words.
