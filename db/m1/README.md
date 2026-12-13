# M1 database work in progress

**Nothing here is deployed or deployable.** Supabase reads migrations from
`supabase/migrations/`, not from this folder. These files become one migration only after the
founders approve the finished M1, and `20261012000002` is provisionally reserved for it.

| File | What it is |
| --- | --- |
| `01_draft_field_validation.sql` | Private functions that decide whether a draft's fields are acceptable. No tables, grants, policies or publishing |
| `draft-fields.cases.mjs` | Accept and reject cases used by both the application and the database |

Tests: `scripts/m1-draft-fields-*.mjs`, part of `npm test`.

## What the functions do

`private.draft_fields_violation(owner, fields, complete)` returns NULL if the fields may be
stored, otherwise the first problem as `field:code`. Later slices call it when creating, saving and
publishing a draft.

## Three layers, one of which enforces

| Layer | Code | Purpose | Today |
| --- | --- | --- | --- |
| Browser | `applyDraftPatch`, `validateDraftFields` | Tell the athlete early, and send only the checked result | Written. No editor uses it yet |
| Server | The same functions, in the future publish route | An early refusal. It must not be relied on, because drafts are saved from the browser straight to the database | Does not exist |
| Database | The functions here | **Enforcement.** An athlete can skip the other two | Written. Nothing calls it yet |

The database checks what it is sent and **never repairs it**.

Today's profile editor is separate from all of this. It saves to the live table and does not check
highlight links.

## Highlight links: one rule on both sides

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

## Where the database is still stricter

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

The same checks (`scripts/m1-draft-fields-suite.mjs`) run in two places:

| Where | What | When |
| --- | --- | --- |
| PGlite 0.3.16 | PostgreSQL 17 compiled to WebAssembly, one connection | Every `npm test` |
| A `postgres:17.12` container, pinned by digest | A real server, with several connections | Every `npm test` in CI. Locally with Docker and `ATHLESITE_POSTGRES_TESTS=1` |

The container has no network, password or secret, and is deleted afterwards. It cannot reach a hosted
project. CI fails, rather than skips, if it cannot start.

A real server can also test row-level security with stand-in roles and simultaneous saves, once there
are tables to test. **Neither place is Supabase.** Still untested until a hosted project exists:
- Supabase's own roles, default grants and event triggers, and whether a migration applies there;
- sign-in tokens, `auth.uid()` from a real session, and the Data API;
- Storage: policies, signed links, listing and caching;
- the publisher credential (gate H0);
- performance on hosted hardware.
