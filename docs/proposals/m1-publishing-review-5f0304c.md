# Independent verification of the four-finding corrections, commit `5f0304c`

> **UNACCEPTED REVIEW EVIDENCE.** The verdict is REVISE. This record approves nothing.

Date: 2026-12-23. Codex CLI (gpt-6.2-sol, high effort), one round, read-only and static. It ran no tests and contacted nothing. It covered the four
findings of the review of `75353c4` and the trust boundaries their corrections changed. The summary, findings, coverage and limitations below
are the reviewer's own words.

**No SQL was changed because of it.** The author reproduced both findings locally (PGlite), beside a control. Both are **open**.

## What is left, by kind

| Kind | Finding | What happens |
| --- | --- | --- |
| Athlete-exploitable | None | |
| Supported privileged-operation risk | FR1-PREFLIGHT-002-A, low | An object with exactly the name and arguments of one that M1 creates is there before M1. The hosted check does not say so. `04` then stops with `42723`, "already exists", and changes nothing. Nobody gains access |
| Database-owner override | A stated limit, not a finding | The owner can switch a guard off, drop a table or replace a function |
| Hosted acceptance dependency | Known before | The role check itself, `auth.users`, restores, how a release connects, PostgreSQL 17.12, and the gates |
| Documentation-only | FR1-PREFLIGHT-002-B, low | The check refuses a second `initialize_adult_participation` that only athletes may run. `04` accepts it, and the README did not say so. The check is the stricter of the two |

## Summary

HOLD for updating unaccepted draft PR #54, including for CI and founder inspection. INV-005 is closed. D-SLUG-001 is closed. NEW-NAME-001 is closed against the specified Unicode character classes. FR1-PREFLIGHT-002 closes the original grant-audit gaps, but pre-existing objects can still produce an incorrect installation preflight result. An additional difference from 04 is undocumented.

## Findings

### FR1-PREFLIGHT-002-A (low)

`docs/proposals/m1-hosted-role-check.sql:68-85,179-202`

Supported privileged-operation risk. Before installation, an owner-created public.commit_publication(uuid,uuid) with default PUBLIC EXECUTE passes row 15 because its exact signature is classified as revoked_by_m1. However, db/m1/04_publishing.sql:820 uses CREATE FUNCTION, which refuses the existing signature. Similarly, an owner-only private.has_visible_character(text) passes row 17 but collides with the declaration at 04:622. Neither case requires unexpected grants.

**Smallest correction:** Check for collisions with objects newly created by 04. Limit existing-function grant exemptions to functions actually replaced in place. Add regression fixtures for both examples.

### FR1-PREFLIGHT-002-B (low)

`docs/proposals/m1-hosted-role-check.sql:103-115; db/m1/README.md:114-118`

Documentation-only. An owner-created overload of initialize_adult_participation(text) with PUBLIC EXECUTE revoked and EXECUTE granted only to authenticated fails preflight row 15. The audit at db/m1/04_publishing.sql:499-527 accepts authenticated for that function name regardless of signature. The stricter private-schema checks are disclosed, but this additional difference is absent from the runbook, which says 04 asks the same.

**Smallest correction:** Document the intentional stricter treatment of public overloads and add an authenticated-only overload fixture demonstrating the difference.

## Coverage

- Verified HEAD 5f0304c4cd88667a8b02b660423ed976474c7a85, the clean working tree, the supplied plan checksum and the diff against 75353c4.
- Traced invitation claims, revocations, deletion-address settlement, ALWAYS-enabled row and TRUNCATE triggers, cascading truncation and guards_off().
- Traced username reservations through draft creation, publication, unpublishing, live-row deletion and Auth account deletion. Unique owner and slug constraints support the unchanged-key update case under older snapshots.
- Compared the read-only preflight's catalog queries, exact-signature exemptions and ownership checks with 04's installation declarations and permission audit.
- Inspected the Unicode predicate and representative multilingual names. No supported international name was identified that the new predicate incorrectly rejects.
- Confirmed that DECISIONS.md attributes the lifetime reservation policy to one founder and leaves correction and complete-deletion treatment undecided. Reservation removal remains guarded.
- The four new regression groups directly exercise the original failures and contain assertions that would fail against the preceding implementation, by static inspection.

## Limitations

- Static, read-only review. No tests, builds, edits, delegation, network access or credential inspection.
- PostgreSQL 17.12 execution and CI results remain unverified.
- Hosted roles, grants, Auth privileges, publisher, sweeper, deletion closure, H4 and UI changes remain outside the verified scope.
- NOW.md is stamped against an earlier repository base. Current committed SQL governed this review.
