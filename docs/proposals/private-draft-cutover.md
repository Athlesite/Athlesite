# M1 cutover: what the app must do when the database changes

Status: **requirements only. No editor code is written or approved.** Companion to the
[M1 specification](private-draft-m1-spec.md), section 10. App behavior read from `main` @ `1bcbf70`; database behavior from
PR #47.

**In short:** the current app and the M1 database do not work together. Every mismatch fails closed, so nothing leaks or is
overwritten, but athletes could not save, publish, or unpublish from the editor. Merging PR #47 causes none of this.
Applying M1 does.

## What breaks today's app

| # | Today | After M1 |
| --- | --- | --- |
| 1 | `createProfile` inserts into `athlete_profiles` (`profile-save.ts:349`) | Refused with `42501`. The athlete reads "You need to be signed in", which is untrue |
| 2 | `updateProfile` updates it (`profile-save.ts:726`) | Refused with `42501`: "You don't have permission" |
| 3 | **The editor unpublishes through that same update** | **Refused, so an athlete could not take their page down from the editor.** Only the blocked screen uses `unpublish_own_profile()` |
| 4 | `/edit-profile` loads the live row | A new athlete's live row holds only the username, so the form would look empty |
| 5 | After onboarding, the app opens `/{username}`, which shows the owner the live row | A blank page |
| 6 | Whether an athlete "has a profile" means "has a live row" | Draft and live row can each exist without the other |
| 7 | Photos go to `athlete-media` and are shown by signed URL | Not writable after the full M1. Drafts use a new bucket where signing is refused **even for the owner** |

## What breaks with invitation status

| Status | Today's app | Needed |
| --- | --- | --- |
| `not_invited` | Not in `ParticipationStatus`. `/edit-profile` treats it as blocked and shows **an empty heading and text** | Its own screen: invitation only, and which email address they used |
| Attesting without an invitation | "Couldn't confirm your account. Try again in a moment." Trying again never helps (`OnboardingWizard.tsx:308`) | Check the status before the form is filled in, and say why |
| `revoked` | "**A parent or guardian withdrew their earlier approval.**" Wrong for an adult whose invitation was revoked or whose account is being deleted | Neutral wording, with how to reach a founder |
| `absent` | Attestation screen | No change. It now also means an invitation is waiting |

A failed status request also becomes `absent`. That is safe, because the database decides, but it shows the wrong screen.

## Minimum for a release

**Founder decision, 2026-12-13:** text-only drafts are fine during development, but **the first athlete-facing pilot needs
working photo upload and display.** So M1b and every gate in front of it must pass before any athlete is invited.

**Backend**
1. The finished M1, including publishing. PR #47 alone would leave no way to publish.
2. H0, H1, H5 and H6 passed, with publishing still switched off.
3. M1b, after its gates H1-D, H1-R, H2 and H4 pass. Until then the app hides photo upload, and only founders use it.
4. Before applying M1, check that removing an Auth user clears `athlete_participation` before `athlete_profile_drafts`.
   PostgreSQL orders this by internal trigger names, and the other order would let a save and a removal deadlock. Nothing
   would be lost, but the removal might need repeating.

**App**
1. Create with `create_profile_draft` and save with `save_profile_draft`, sending only the checked result of
   `validateDraftFields` or `applyDraftPatch`. No direct write to `athlete_profiles` remains.
2. Keep `draft_id` and `revision` and send them with each save, one save at a time.
3. On `PT409`: stop saving, keep the athlete's text on screen, and offer to reload. Never resend over a newer version.
4. On `42501`: read the status again and show the matching screen. On `23514`: show the problem on the field named in
   `details`. On `23505`: ask for another username; if a draft exists, save the new one, then create again.
5. After a lost response, read the draft again before retrying (`reconcileDraftSave` in PR #40).
6. Load the editor and the owner's preview from the draft, not the live row.
7. Unpublish only through `unpublish_own_profile()`, in **every** state, working even when publishing is off.
8. Handle all four combinations:

   | Draft | Live row | Show |
   | --- | --- | --- |
   | No | No | Onboarding |
   | Yes | Yes | Editor |
   | Yes | No | Editor. Calling create restores the username reservation and ignores the fields sent |
   | No | Yes | Offer to start a new draft, and unpublish if the page is live |

9. Add `not_invited`, and correct the `revoked` text.
10. Show draft photos by authenticated download, not by signed URL.
11. Show published photos by a signed link made for each view, as today, and never store one. After unpublishing, say that the
    page is down and that people who already have a link to the photo may still see it for a while. Give no time until H2 has
    measured one.

**Operations**
1. The deletion tool runs `private.open_account_deletion` first and knows about drafts, or refuses to report completion.
   It also ends an unclaimed invitation: [`account-deletion-invitations.md`](account-deletion-invitations.md).
2. A founder adds the migration and its pin, from the release folder.
3. Invitations are added only after the app is verified.

## Order

1. Merge the app behind a maintenance switch that is off by default. It must keep the public page and unpublish available.
2. Confirm production still has no profile rows and no photos. M1 refuses to apply otherwise.
3. Switch maintenance on. Apply M1, with publishing off. Deploy the new app.
4. Verify with founder test accounts: invited, not invited, revoked, two tabs saving at once, unpublish.
5. Switch maintenance off, then publishing on. Apply M1b once its gates pass, and test photos end to end. **Then** invite.

An old tab left open keeps the old code. Its saves are refused, and its unsaved text is lost on reload. With no athletes in
production at cutover, this affects founders only.

**Rollback.** The old app cannot run on the new database, so do not redeploy it. Go back to maintenance, switch publishing
off, and fix forward. Unpublishing keeps working throughout.

## Tests the release needs

- Each error code and each of the four combinations above, in the app.
- A check that no code writes `athlete_profiles` directly.
- `not_invited` and an adult `revoked` show real text.
- Unpublish from the editor with publishing off, and after an invitation is revoked.
- On the hosted test project: `PT409` arrives as HTTP 409 with `details` intact.

## For the founders

- The wording for "not invited" and "access ended".
- Who builds the editor, and how it fits with Willy's design branches. This document assumes no design.
