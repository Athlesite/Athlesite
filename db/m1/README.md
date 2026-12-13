# M1 database work in progress

**Nothing here is deployed or deployable.** Supabase reads migrations from
`supabase/migrations/`, not from this folder. These files become one migration only after the
founders approve the finished M1, and `20261012000002` is provisionally reserved for it.

| File | What it is |
| --- | --- |
| `01_draft_field_validation.sql` | Private functions that decide whether a draft's fields are acceptable. No tables, grants, policies or publishing |
| `draft-fields.cases.mjs` | Accept and reject cases used by both the application and the database |

Tests: `scripts/m1-draft-fields-sql.test.mjs`, part of `npm test`.

## What the functions do

`private.draft_fields_violation(owner, fields, complete)` returns NULL if the fields may be
stored, otherwise the first problem as `field:code`. Later slices call it when creating, saving and
publishing a draft.

The application (`src/lib/draft-fields.ts`) checks input first and sends the **checked result**.
The database checks that result again and **never repairs it**.

## Where the database is stricter

Everything the database accepts, the application accepts. These are refused by the database only.

**Changed by the application first, so an athlete never notices:**
- spaces around a highlight URL;
- a lower-case accent color;
- `{}` for design settings. The application sends all settings written out;
- a height or weight that is only a whole number after JavaScript rounds it.

Photo positions and zoom are different: sent directly to the database, a value in range keeps up to
40 decimal places, where the application would round it to about 17 digits.

**Accepted by the application, then refused on save.** The editor must show these as an error:
- highlight URLs with a user name, an IP address, a non-ASCII or `xn--` host name, a host ending in
  a dot, a port with no number, or a control character;
- YouTube addresses in an unusual form, unless they start with `https://` and pass the rules above: a
  port, `//` with no scheme, `..` or extra parts in the path, a percent-encoded video id or
  parameter name, or a space;
- a photo position with more than 40 decimal places.

The cause is JavaScript's URL parser, which SQL cannot reproduce and which changes between Node
versions: `https://xn--a/` is refused by one and accepted by another. Accepting addresses the parser
might reject was ruled out, so the database refuses what it cannot confirm. **Before drafts are
connected to the editor, the application should apply the same narrower URL rule**, so an athlete
sees the problem while typing.

## What the tests do not show

They run in PGlite 0.3.16: PostgreSQL 17 compiled to WebAssembly, with a single connection. It is a
development dependency only, and the tests fail if it stops being PostgreSQL 17.

They show what these functions return. They do **not** show hosted row-level security, concurrent
saves, Storage behavior, Supabase's own roles and defaults, or performance. Those need a real
PostgreSQL server and later a hosted test project.
