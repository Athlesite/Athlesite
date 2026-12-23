# Independent verification of the seven-finding corrections, commit `75353c4`

> **UNACCEPTED REVIEW EVIDENCE.** The verdict is REVISE. This record approves nothing.

Date: 2026-12-22. Codex CLI (gpt-6.2-sol, high effort), one round, read-only and static. It ran no tests and contacted nothing. It
covered the seven findings of the review of `8fe03f6` and what their corrections changed. The summary, findings, coverage and
limitations below are the reviewer's own words.

**No SQL was changed because of it.** The author then reproduced all four findings locally, each beside a control. All four are **open**.

## Severity and what each one needs

| Finding | Severity | What must be true first | Reproduced |
| --- | --- | --- | --- |
| INV-005, partly open | Medium | M1 installed. An athlete who claimed address A has moved to B, with a deletion open. The owner empties `pilot_invites` with `TRUNCATE` and loads an older unclaimed invitation for A. No athlete can cause it | PGlite: another account then claims A, and `guards_off()` names nothing. Without the `TRUNCATE` that account is refused |
| D-SLUG-001, partly open | Medium | Publishing enabled. The owner inserts a live row by hand in a transaction above `READ COMMITTED`, begun before the username was published and its page deleted. The athlete functions refuse such a transaction | PostgreSQL 17.11: accepted at `REPEATABLE READ` and `SERIALIZABLE`, refused at `READ COMMITTED` |
| FR1-PREFLIGHT-002, partly open | Low | A `private` table with an unexpected grant, or another function named `initialize_adult_participation`, is there before M1. No access is gained: `04` refuses to install. The check only fails to say so beforehand | PGlite: the check gives the same answers as without them, and `04` refuses both |
| NEW-NAME-001, **new** | Low | Publishing enabled, and an eligible athlete who enters only U+200E or U+200F. It affects only that athlete's own page | PGlite: both are published. A non-breaking space is refused |

M1 is not installed and publishing is off, so none of them can happen on a project today.

## Summary

HOLD for updating draft PR #54. Reviewed HEAD 75353c4ad2066c34ba0574ec7b8a19c7566fa88b against 8fe03f6. INV-004 closed. INV-005 partially open through TRUNCATE during maintenance. FR1-CLI-001 closed. D-SLUG-001 closed for ordinary athlete RPCs but open for privileged writes under stale snapshots. FR1-PREFLIGHT-002 still open. D-NAME-002 closes the original Unicode whitespace defect, with a related visibility-validation defect remaining. RELEASE-002 closed. The deletion closure prerequisite and pending username policy are documented.

## Findings

### INV-005 (medium)

`db/m1/05_end_unclaimed_invitation.sql:122-135`

One of the seven. Both invitation guards are row-level triggers, so TRUNCATE public.pilot_invites bypasses them even when enabled ALWAYS. Suppose an athlete claimed address A, subsequently verified address B, and opened a deletion. Address B is recorded in deletion_addresses, while the revoked claimed invitation for A supplies the remaining protection. An accidental maintenance truncate followed by loading an older unclaimed invitation for A removes that protection. A different account can subsequently claim A. guards_off() reports no missing guards. This contradicts the maintenance protection described at docs/proposals/m1-trust-boundary.md:84-86. Reachable after M1 installation through privileged maintenance without disabling any trigger.

**Smallest correction:** Add an ALWAYS-enabled BEFORE TRUNCATE guard in 05, include it in guards_off(), and test the truncate refusal in replica mode. Keep 02 frozen.

### D-SLUG-001 (medium)

`db/m1/04_publishing.sql:184-227`

One of the seven. The AFTER trigger relies on reservation queries seeing the latest committed state. A privileged REPEATABLE READ transaction can establish its snapshot before another transaction publishes username X and deletes its live row. After that transaction commits, the first transaction can insert an unpublished live row for another owner using X. The live unique index finds no surviving conflicting row, while require_free_username cannot see the newly committed reservation. The original owner is subsequently prevented from recreating their page by the live unique constraint. Athlete RPCs reject alternate isolation levels through db/m1/02_private_drafts.sql:143-145, but the new trigger's direct-write path does not. Reachable after publishing is enabled and through an ordinary privileged SQL write using a stale snapshot.

**Smallest correction:** Require READ COMMITTED for live-row insertion and changes affecting username ownership, or enforce reservation consistency independently of snapshot visibility. Preserve the unconditional ability to unpublish and add a two-session regression.

### FR1-PREFLIGHT-002 (low)

`docs/proposals/m1-hosted-role-check.sql:45-88`

One of the seven. The preflight examines only three public tables and selected public functions. A pre-installation private schema containing a table with UPDATE granted to an otherwise unrelated role can pass all sixteen checks. Slice 01 accepts an existing private schema, while 04:386-417 audits every ordinary or partitioned table in that schema and refuses the grant. A pre-existing overload of initialize_adult_participation with default PUBLIC EXECUTE similarly passes the preflight's known-grantee exclusion, although 04:490-518 audits overloads by name and 02 revokes only the specified signature. Reachable before installation through existing database objects or grants.

**Smallest correction:** Include existing private tables and functions in the preflight audit. Match public function exemptions to the exact signatures whose grants M1 changes. Add fixtures for both disagreement cases.

### NEW-NAME-001 (low)

`db/m1/04_publishing.sql:628-635`

NEW, directly related to D-NAME-002. The amended contract at db/m1/README.md:62 and docs/proposals/private-draft-m1-spec.md:602 requires a visible character. A first name consisting solely of U+200E LEFT-TO-RIGHT MARK passes draft validation and the new regular expression despite rendering without a visible glyph. The same applies to U+200F RIGHT-TO-LEFT MARK. Reachable by an eligible athlete calling save and begin once publishing is enabled.

**Smallest correction:** Extend the blank-only predicate to cover invisible Unicode formatting characters consistently with the stated contract. Test format-only names and real multilingual names containing those characters.

## Coverage

- Verified the reviewed commit identity, clean working tree and diff against 8fe03f6.
- Traced deletion timestamps through guard_account_deletion, opening, reopening, address settlement and the test-only closure helper.
- Traced invitation claims, revocations, replica-mode guards, address settlement and guard inventory checks.
- Compared the CLI-role prohibition and hosted preflight with the installation permission audit.
- Traced username reservation creation, draft saving and recreation, publication locking, unpublishing, owner deletion and Auth account removal.
- Inspected the Unicode predicate against draft validation and the added negative and positive cases.
- Read the changed concurrency and refusal fixtures statically. The principal regression assertions target the original failures, with the additional cases identified above missing.
- Verified the draft PR provenance corrections, pending username policy, pending review status and documented requirement to install close_account_deletion before opening any pilot athlete deletion.

## Limitations

- Static, read-only review. No tests, builds, edits, delegation, network access or credential inspection.
- Used the supplied inline plan. Its external file and SHA256 were not independently checked because the file lies outside the repository boundary.
- NOW.md is stamped against an earlier repository base. Current Git and SQL evidence governed this review.
- Hosted Supabase roles, grants, Auth privileges and behavior, PostgreSQL 17.12 CI results, H4, the publisher, sweeper, deletion closure and UI work remain outside the verified evidence.
