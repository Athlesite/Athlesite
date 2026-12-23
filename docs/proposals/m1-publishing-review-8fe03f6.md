# Independent review of the corrections after the founder review, commit `8fe03f6`

> **UNACCEPTED REVIEW EVIDENCE.** The verdict is REVISE. This record approves nothing.

Date: 2026-12-22. Codex CLI (gpt-6.2-sol, high effort), one round, read-only and static. It ran no tests and
contacted nothing. It covered the answers to the sixth review, which had not been reviewed, and the corrections to the founder
review of pull request #54. The findings are the reviewer's own words.

**Nothing was changed because of it.** The author then reproduced the six findings in the SQL and the role check locally (PGlite, not hosted),
and found the seventh in the text. All seven are open.

## Summary

HOLD for updating draft PR #54. Reviewed HEAD 8fe03f64be9a68fead0a8e7c201e88c410537eb1.

A — STATE-001 closed. STATE-002 closed. INV-004 partially open. INV-005 still open, including the hosted Auth trigger limitation. LOCK-001 closed. PUB-002G-2 closed. MIG-001 blocked by external release-approval evidence, with the repository check implemented. INSTALL-001 blocked by upload-stop and H4 evidence, with the procedural corrections implemented. RELEASE-001 closed. RELEASE-002 still open.

FR-1 — REVISE. The membership exception itself is narrowly expressed, but CLI-role enforcement and the hosted preflight disagree.

FR-2 — PASS on static inspection. Ordinary writes cannot prematurely close a deletion. The coordination checks, installation checks, concurrency protection and documented privileged-owner limitation are consistent. The test-only closure helper does not invalidate the new refusal tests.

D — Details suppression and provisional expiry are correctly implemented and recorded. The username lock has a delete-and-recreate escape, and first-name validation accepts some whitespace-only values.

## Findings

### INV-004 (medium)

`db/m1/06_project_state.sql:143-167`

An ordinary owner SQL statement can change opened_at on an open deletion without setting the function marker. This contradicts the direct-write protection described in docs/proposals/m1-trust-boundary.md and corrupts the timestamp intended to establish the upload-drain period. Reachable once M1 is applied.

**Smallest correction:** Protect changes to opened_at with the existing function marker, permitting the legitimate reset in open_account_deletion. Add a direct-write refusal assertion.

### INV-005 (medium)

`db/m1/05_end_unclaimed_invitation.sql:92-132`

In replica mode, guard_pilot_invite is skipped. An existing claimed invitation belonging to an open deletion can be transferred to a different UID and have revoked_at cleared. Both conditions in guard_ended_invitation exclude this transition because the old and new owners are non-null. The new UID can subsequently use the claimed invitation. This contradicts the claim in docs/proposals/m1-trust-boundary.md that the deletion-relevant invitation protection survives replica mode. Reachable after M1 is applied through privileged maintenance.

**Smallest correction:** Enable guard_pilot_invite ALWAYS in 05 without modifying frozen 02. Add a replica-mode regression test for transferring or restoring a revoked claimed invitation and for inserting a preclaimed invitation.

### FR1-CLI-001 (medium)

`db/m1/04_publishing.sql:319-375`

The installation audit rejects cli_login_postgres through its memberships or grants, but has no explicit refusal for that role's presence. A cli_login_postgres role with no protected memberships or grants passes the audit. The hosted preflight rejects it at docs/proposals/m1-hosted-role-check.sql:72-74, and the README describes its presence as categorically prohibited. Reachable during installation.

**Smallest correction:** Make the SQL installation audit enforce the documented CLI-role prohibition consistently with the preflight. Test a CLI login with no memberships as well as one belonging to the migration owner.

### FR1-PREFLIGHT-002 (low)

`docs/proposals/m1-hosted-role-check.sql:19-91`

All twelve checks can report ok when an unrelated role has an UPDATE grant on the existing athlete_profiles table or when that table has RLS disabled. The actual audit refuses both at db/m1/04_publishing.sql:320-328 and 365-368. The preflight's stated omission concerns grants on objects that do not exist yet, even though these objects already exist. Reachable before installation.

**Smallest correction:** Check existing protected relations and their surviving grants and RLS settings, or explicitly describe the preflight as a partial role-graph check that cannot predict those installation refusals. Add a disagreement fixture.

### D-SLUG-001 (medium)

`db/m1/04_publishing.sql:538-542`

The username lock depends on published_at on the current live row. Authenticated owners retain DELETE access, and db/m1/02_private_drafts.sql:670-681 recreates a missing live row using the draft username. An eligible athlete can publish, save a different draft username, delete the live row and recreate it. The replacement has no published_at and can publish under the new username. The amendments disclose that deletion frees the username, but the approved contract and DECISIONS.md do not resolve this same-account bypass. Reachable once publishing is enabled.

**Smallest correction:** Resolve the username reservation lifetime explicitly with the founders. If the approved pilot lock covers the continuing athlete account, preserve its first published username across live-row deletion and recreation. Cover that sequence in the publishing suite.

### D-NAME-002 (low)

`db/m1/04_publishing.sql:535-537`

The C-collation POSIX space test accepts a first name consisting solely of a non-breaking space (U+00A0), while the existing application first-name validation uses JavaScript trim and rejects it. The draft validator permits the string, so a direct caller can publish a visually blank first name. Reachable once publishing is enabled.

**Smallest correction:** Align the publication-required-name predicate with the application's whitespace semantics and add a Unicode whitespace-only case.

### RELEASE-002 (low)

`docs/proposals/m1-publishing-amendments.md:171`

The review-status table still says no pull request exists, immediately before the recorded founder review of PR #54 at 6df1cdc. The manifest also opens by asserting that nothing was copied, pushed or opened. These statements conflict with the supplied commit provenance and the document's own account of PR #54. Reachable now.

**Smallest correction:** Update the historical statements to identify the existing draft PR and the local, independently reviewed correction commit. Preserve the unaccepted release status.

## Coverage

- Verified the plan SHA256 and checked the clean checkout and reviewed commit identity.
- Compared previously-reviewed against 6df1cdc and 6df1cdc against HEAD, using the previous independent review as the finding inventory.
- Traced deletion records, invitation claims and revocations, address settlement, Auth triggers, cutover functions, owner locks, and their direct-write protections through SQL 02, 04, 05 and 06.
- Examined role membership traversal, ADMIN, INHERIT and SET options, predefined write roles, ownership, direct grants, RLS attributes and the service_role path. The hosted preflight is read-only.
- Inspected the installation transaction, closure refusal tests, replica-mode tests, PostgreSQL concurrency fixtures and the tests-only closure helper. COPY is covered by the row-trigger mechanism, with no dedicated COPY regression identified.
- Traced deletion CLI reporting, migration checks, policy and hash checks, their CI test entry points, release provenance and founder runbooks.
- Traced draft creation and saving, publication validation and commit, owner deletion permissions, public projection, section visibility and expiry.

## Limitations

- Static, read-only review. No tests, builds, edits, network access, credential inspection or delegation.
- NOW.md is stamped against an earlier repository base. Current Git and source evidence governed the review.
- Hosted Supabase role attributes, grants, membership options, actual service_role reachability and auth.users privileges require hosted verification. Auth transaction isolation, restoration behavior and trigger compatibility remain externally blocked.
- PGlite fixtures and local PostgreSQL 17.11 evidence are distinct from hosted evidence. No pinned PostgreSQL 17.12 CI results were independently established for HEAD.
- Protected independent release approval, the approved legacy-upload stop mechanism and H4 completion bounds remain externally blocked.
- The publisher, sweeper, their credentials and hosting, close_account_deletion, and complete account removal after M1 remain unimplemented or externally blocked. UI changes and the acknowledged M1b candidate mismatch remain outside this verdict.
- The documented privileged-owner ability to disable and restore triggers remains an explicit trust boundary. Missing Auth address events during replica-mode maintenance still require hosted resolution and reconciliation.
