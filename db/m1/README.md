# M1 database work in progress

**Nothing here is deployed or deployable.** Supabase reads migrations from
`supabase/migrations/`, not from this folder. These files become one migration only after the
founders approve the finished M1, and `20261012000002` is provisionally reserved for it.

| File | What it is |
| --- | --- |
| `01_draft_field_validation.sql` | Private functions that decide whether a draft's fields are acceptable |
| `02_private_drafts.sql` | Invitations, eligibility, the draft table, and the functions that create and save a draft. No publishing, no Storage |
| `draft-fields.cases.mjs` | Accept and reject cases used by both the application and the database |

Tests: `scripts/m1-*.mjs`, part of `npm test`. The specification is
`docs/proposals/private-draft-m1-spec.md` in PR #40.

## Drafts (slice 2)

| Caller | May do |
| --- | --- |
| Owner, eligible | `create_profile_draft(p_fields)`, `save_profile_draft(p_draft_id, p_expected_revision, p_changes)` |
| Owner, always | Read and delete their own draft and live row; `unpublish_own_profile()` |
| Founder, SQL editor | `private.revoke_pilot_invite(email)`, `private.open_account_deletion(uid)`; add and edit **unclaimed** invitations |
| Anyone else | Nothing |

**Eligible** (`private.owner_eligible`) means all of: the account exists, its invitation is claimed and not
revoked, no account deletion is open, and it has an approved **adult** record. An athlete claims the
invitation for their confirmed email address by attesting (`initialize_adult_participation`).

| Error | Meaning | What an editor should do |
| --- | --- | --- |
| `PT409` (HTTP 409) | The draft was saved elsewhere, deleted or replaced | Reload; never resend over it |
| `42501` | Not eligible, or signed out | Read `participation_status()` |
| `23514` | A field is not acceptable; `details` is `field:code` | Show it on the field |
| `23505` | Username taken, on create only | Ask for another. If a draft already exists, **save** the new username first: create then uses the draft's, not the one sent |

Things that may surprise:
- Creating a draft also makes an unpublished live row. It reserves the username and holds **nothing else**,
  so no draft content is stored outside the draft table.
- Changing the username in a draft does not reserve the new one. Publishing will.
- `participation_status()` has a new value, `not_invited`. `src/lib/participation.ts` does not know it yet.
- Clients can no longer insert or update `athlete_profiles`. **Today's editor saves that way, so this must go
  live together with the new editor, never before it.**
- A revoked athlete keeps read and delete access to their data, as today.

### Choices the specification left open

- `revoke_pilot_invite` and `open_account_deletion` are in the `private` schema, so the Data API cannot
  reach them even if a grant were added by mistake.
- A draft made when a live row already exists is filled from `p_fields`. The specification describes
  rebuilding it from the published page, which needs `hero_source_path`; the publishing slice decides.
- A transaction that is not `READ COMMITTED` is refused, because it could miss a revocation.
- The new tables give nothing to `service_role` either. Nothing uses it.

### Left for later slices

- Publishing, and the live table's new columns, constraints and revision.
- Both new photo buckets, and every Storage policy.
- **Closing an account deletion.** It needs a proven limit on late uploads (gate H4). Until then a
  deletion, once opened, stays open, and its invitation row, which holds an email address, is kept.
- Updating `scripts/delete-athlete-account.mjs`, which does not know drafts. The draft is removed with the
  Auth user, its last step. For the pilot, run `open_account_deletion` **before** that tool. Without it,
  removing the Auth user while the athlete is creating a draft or accepting newer terms can deadlock.
  PostgreSQL then cancels one of the two (`40P01`) and nothing partial is kept; if it was the removal, run
  it again. A first attestation at that moment fails with `23503`. Saving is not affected.
- `open_account_deletion` ends the invitation the account **claimed**. One sent to the same address but never
  claimed stays usable by a new account. To end that too, also run `revoke_pilot_invite(email)`.
- The checks at cutover: exact migration history, no profile rows, no stored photos.

### Guardian support later

Being 18 or older is a limit of this pilot, not a permanent rule. The tables already hold minor records;
only eligibility refuses them. To admit approved minors, a reviewed migration would:
1. split `private.owner_eligible` into "may store" (approved, adult or minor) and "may publish" (adult, or
   the later guardian approval of an exact revision). `participation_allows_retention` and
   `participation_allows_publication` are still separate functions so each can call its own;
2. make the functions that approve, decline or revoke a minor take `private.lock_owner`, so the rule that
   nothing is written after a revocation still holds;
3. decide how a minor gets an invitation, because claiming one is now part of adult attestation.

Any guardian migration that replaces a function in `02_private_drafts.sql` must be reviewed against it.

## Draft fields (slice 1)

`private.draft_fields_violation(owner, fields, complete)` returns NULL if the fields may be
stored, otherwise the first problem as `field:code`. Creating and saving a draft call it, and
publishing will.

### Three layers, one of which enforces

| Layer | Code | Purpose | Today |
| --- | --- | --- | --- |
| Browser | `applyDraftPatch`, `validateDraftFields` | Tell the athlete early, and send only the checked result | Written. No editor uses it yet |
| Server | The same functions, in the future publish route | An early refusal. It must not be relied on, because drafts are saved from the browser straight to the database | Does not exist |
| Database | The functions here | **Enforcement.** An athlete can skip the other two | Written, and called by the draft functions. Not deployed |

The database checks what it is sent and **never repairs it**.

Today's profile editor is separate from all of this. It saves to the live table and does not check
highlight links.

### Highlight links: one rule on both sides

`src/lib/highlight-url.ts` and `private.draft_highlight_url_ok` follow the same steps and are tested to
give the same answer. **Change both together.** Accepted:
- an empty slot;
- an `https://` address with a plain host name, and a port if it has one;
- a YouTube address the profile page embeds: `watch?v=`, `youtu.be/`, `embed/` or `shorts/`, also typed with
  `http` or without a scheme.

Pilot policy refuses addresses that only a full URL parser could judge, though a browser may open
them:
- a user name, an IP address, or a non-ASCII or `xn--` host name;
- a host ending in a dot, a port with no number, or a control character;
- YouTube without `https://` in an unusual form: a port, `//` with no scheme, `..` or extra parts in the
  path, a percent-encoded video id or parameter name, or a space.

The application used to ask JavaScript's URL parser. SQL has no equivalent, and the parser's answer
changes between Node versions (`https://xn--a/` was refused by one and accepted by another).

### Where the database is still stricter

Changed by the application first, so an athlete never notices:
- spaces around a highlight link;
- a lower-case accent color;
- `{}` for design settings. The application sends all settings written out;
- a height or weight that is only a whole number after JavaScript rounds it.

Accepted by the application, then refused on save:
- a photo position with more than 40 decimal places, which the editor has no reason to produce.

Sent directly to the database, a photo position or zoom in range keeps up to 40 decimal places, where
the application would round it to about 17 digits.

## What the tests do not show

| Where | What | When |
| --- | --- | --- |
| PGlite 0.3.16 | PostgreSQL 17 compiled to WebAssembly, one connection | Every `npm test` |
| A `postgres:17.12` container, pinned by digest | A real server, with several connections | Every `npm test` in CI. Locally with Docker and `ATHLESITE_POSTGRES_TESTS=1` |

The same checks run in both. Permissions, row-level security and simultaneous saves count as tested only
on the real server. The draft tests apply the 11 real base migrations first, over small stand-ins for
`auth`, `storage` and Supabase's roles and default grants.

The container has no network, password or secret, and is deleted afterwards. It cannot reach a hosted
project. CI fails, rather than skips, if it cannot start.

**Neither place is Supabase.** Still untested until a hosted project exists:
- whether the files apply there: `postgres` is a superuser in the container and is not on Supabase, and the
  real `auth.users` is larger than the stand-in (`deleted_at` and `email_confirmed_at` are assumed);
- Supabase's event triggers, and whether its roles and default grants match the stand-ins;
- sign-in tokens, `auth.uid()` from a real session, an email change during a claim, and the Data API,
  including that `PT409` arrives as HTTP 409;
- Storage: policies, signed links, listing and caching;
- the publisher credential (gate H0);
- performance on hosted hardware.
