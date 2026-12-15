# Invisible characters in the link rule and the text rules

Status: **recorded for a later, coordinated TypeScript and SQL security review.** Found 2026-12-15 while testing the
Studio adapter. **No validator behaviour was changed**, in TypeScript or in SQL, and nothing here is a decision.
**No independent review has looked at this.** Evidence below was measured, not assumed.

## What was found

`isAcceptableHighlightUrl` (`src/lib/highlight-url.ts`) and `private.draft_highlight_url_ok`
(`db/m1/01_draft_field_validation.sql`) refuse spaces and control characters, but only the characters up to
`U+200A` and a few others. Every other invisible "format" (Unicode category `Cf`) character is accepted inside a
link's **path or query**.

| Measured | Result |
| --- | --- |
| Format, space, line-separator and control code points tested (all of Unicode) | the rule was run on `https://example.com/a<char>b` for each |
| Accepted by the TypeScript rule | **169** (all category `Cf`) |
| Of those, accepted by the SQL rule | **169 of 169**: the two rules agree exactly |
| Accepted in the **host name** position | **0** (a host must be plain ASCII letters, digits, `-`, `_`) |
| Accepted in the query position | 169 of 169 |

The accepted characters, as ranges: `U+00AD` (soft hyphen); `U+0600` to `U+0605`; `U+061C` (Arabic letter mark);
`U+06DD`; `U+070F`; `U+0890`, `U+0891`; `U+08E2`; `U+180E`; **`U+200B` to `U+200F`** (zero-width space, zero-width
non-joiner, zero-width joiner, left-to-right and right-to-left marks); **`U+202A` to `U+202E`** (bidirectional
embedding and **override** controls); **`U+2060` to `U+2064`** (word joiner and invisible operators);
**`U+2066` to `U+206F`** (bidirectional isolates and deprecated format controls); `U+FFF9` to `U+FFFB`;
`U+110BD`, `U+110CD`; `U+13430` to `U+1343F`; `U+1BCA0` to `U+1BCA3`; `U+1D173` to `U+1D17A`; `U+E0001`; and
**`U+E0020` to `U+E007F` (the invisible "tag" characters)**. (`U+FEFF` is already refused by the link rule.)

The existing generated parity tests include `U+200B` and `U+200D` among their pieces, so both sides were
*compared*; the tests check that TypeScript and SQL **agree**, not that the answer is **safe**.

## It is wider than links

The ordinary text fields (`first_name`, `bio`, `city`, `recruiting_contact`, `nil_contact`, `social_*`, `position`
and the rest) go through the `storable` rule. Probed with `applyDraftPatch`, **every character in the table above
that was tried is accepted there too**: zero-width space, right-to-left override, left-to-right isolate, soft
hyphen, word joiner, a tag letter, `U+FEFF`, `U+2028`, tab and newline. **Only NUL was refused**, because
PostgreSQL cannot store it.

## Why it might matter

1. **Hidden or reordered text.** A bidirectional override (`U+202E`) or isolate can make a displayed link or name
   read differently from what is stored. In a link the host is plain ASCII, so a *domain* cannot be disguised,
   but the visible path, a link label and any text field can be.
2. **Invisible content.** Zero-width characters and the tag characters (`U+E0020` to `U+E007F`) are invisible
   and can carry text a reader does not see. That matters wherever stored text is read by a program, a search
   index, a log, or an AI assistant, which may act on text a person cannot see.
3. **Look-alike values and duplicate detection.** Two values that differ only by an invisible character look
   identical and compare as different.

## Why it may be intentional, or hard to change

- Some of these are **legitimate in text**: the zero-width joiner builds emoji sequences and several scripts;
  the zero-width non-joiner is needed for Persian and other scripts; left-to-right and right-to-left marks are used
  in bilingual names; the tag characters are part of regional flag emoji. A blanket ban in names and bios would
  break real names and emoji.
- In a **link** a raw format character is almost never legitimate, because addresses are normally
  percent-encoded.

## Options for the review (none chosen)

| Option | Effect | Trade-off |
| --- | --- | --- |
| A. Refuse every `Cf` character in links only | closes the link case | leaves the text fields as they are |
| B. Refuse bidirectional controls, tag characters and zero-width characters in links and in single-line text | targets the risky subset | breaks some emoji and some scripts unless exceptions are made |
| C. Accept on save, **strip or visibly mark** at display | no data refused | every display surface must do it; stored data still carries them |
| D. Normalize on save (remove the risky subset), tell the athlete | athlete sees what is stored | changes what was typed; needs a notice |
| E. Leave, and document | no change | risk accepted |

Any change must be made in **both** `highlight-url.ts` and the SQL function in one change, with the shared parity
cases extended (the existing suite already generates addresses and compares the two), and the same for the text
rules and `db/m1/draft-fields.cases.mjs`. It also touches the Studio's own input rules and the demo.

## Questions for the reviewers

1. Which of the classes above are legitimate in each field kind (name, bio, handle, link label, link address)?
2. Should the rule differ for **multi-line** text (bio, custom section) and **single-line** text?
3. Is display-side handling (option C) already required by the published-page escaping work, or is it new?
4. Does the same gap exist in the live profile table's save path (`profile-save`, the older form), outside M1?
5. Is there a requirement to forbid values that are only invisible (an empty-looking name)?

## How the measurement was made (repeatable)

A throwaway script enumerated every code point in categories `Cf`, `Zs`, `Zl`, `Zp` and `Cc`, built
`https://example.com/a<char>b`, `https://example.com/?a<char>b` and `https://exa<char>mple.com/`, and asked both the
TypeScript rule and the SQL function (run in the in-memory PostgreSQL used by the M1 tests). Text fields were
probed with `applyDraftPatch`. The script is not kept in the repository; the review can regenerate it from this
description.
