# M3 candidate: the public design

**Nothing here is deployed or deployable. Two independent reviews asked for changes (`docs/proposals/publishing-recovery-review.md`), and the last corrections have not been reviewed.** Supabase does not read this folder. It exists
so that the founders can review a concrete proposal and so that the local rehearsal can show a real page.

The founders asked for a separate public-design read, with one condition: if separate reads cannot guarantee one coherent
version, use a versioned combined answer. They cannot, so `01_published_page.sql` is the combined answer.

| Option | Coherent? | Why |
| --- | --- | --- |
| Profile read, then design read | **No** | Two calls are two transactions. A publish can commit between them, and the 18 columns hold no revision to compare. `m3-published-page-postgres.test.mjs` produces the mixture on purpose |
| Design, profile, design again, equal revisions | Yes | Three calls, a retry loop, and it holds only if every reader does it right |
| **One combined answer** (this file) | **Yes** | One statement, one snapshot |
| A design column in the 18-column read | Yes | Changes invariant I8 |

## What it answers

`public.get_published_page(profile_slug)`, for `anon` and `authenticated`:

`{ "contract": 1, "version": "<random id>", "profile": { the 18 columns }, "design": { … } }`, or `null`.

- `get_published_profile_by_slug` is not changed. It is called, so the two can never disagree about what is public.
- The design is the one `commit_publication` wrote to the live row. Drafts are not read.
- It answers only while the record of the last commit names the row's present revision and photo. Otherwise `null`.
- The design is an allow-list. It does not tell which private sections an athlete hid, their order or their layouts, nor where a hidden or
  empty Story, Film or Details was put.

## To decide or review

1. **Founders:** is a combined answer beside the 18 columns inside I8 as written ("the public RPC returns its 18 columns and nothing
   more"), or does I8 need an amendment that names this second function? Nothing here changes I8.
2. **Founders:** `version` becomes public. It is the random id of that one publish. It is not the revision, which would tell how often an
   athlete changed or took down their page (review of 2026-12-24). It can be left out.
3. **Reviewer:** the `null` after a write that is not a publish; the grants; that no other function changed.
4. **Before it becomes a migration:** `begin;` and `commit;` around it, a founder's
   `private.start_cutover('m3-public-design')` before it, and a version later than M1's.
5. The photo is not part of the snapshot: its link is signed in a second call. A page read just before a republish names a photo that
   may no longer be signed. The reader must then read the page again (`src/lib/published-page.ts` does).

Tests: `scripts/m3-published-page*.mjs`.
