# Independent review of the M1 publishing work, commit `bdbce67`

> **UNACCEPTED REVIEW EVIDENCE.** The verdict is REVISE. This record approves nothing.

Date: 2026-12-22. Codex CLI (gpt-6.2-sol, high effort), one round, read-only and static. It ran no tests and
contacted nothing. The findings are the reviewer's own words. What was done about them is in
`m1-publishing-amendments.md`, section 5.

## Summary

PUB-001C verified; PUB-001D unresolved; INV-001 unresolved; INV-002 unresolved; PUB-002E unresolved; PUB-002F unresolved; PUB-007B verified. HOLD for repository-only publisher-runtime design until the authorization, invitation lifecycle and deletion completion defects are resolved. Formal publishing acceptance remains blocked.

## Findings

### PUB-001E (medium)

`db/m1/04_publishing.sql:304-328`

The authenticated DELETE exception still assumes that authenticated is subject to RLS. The auditor also exempts authenticator unconditionally from its membership check. Under a role configuration where authenticated has BYPASSRLS, or authenticator both inherits authenticated's permissions and has BYPASSRLS, the effective deletion boundary is broader than intended and the audit can accept it. Reachable after installation with publishing disabled.

**Smallest correction:** Validate the actual role attributes and effective DELETE permissions of both exceptions. Add negative tests for unsafe role configurations while preserving the legitimate API role membership.

### INV-001B (high)

`db/m1/05_end_unclaimed_invitation.sql:48-56; db/m1/02_private_drafts.sql:418-438`

The new invitation trigger checks whether an address belongs to an open deletion only when the resulting invitation is unclaimed. An account can change its verified address to one that already has an unclaimed invitation after its deletion was opened. That existing invitation remains usable. The claim function does not consult the address-level deletion boundary when claiming it, and the trigger excludes the resulting claimed row. The address can therefore remain available for a subsequent account. Reachable with publishing disabled.

**Smallest correction:** Establish a durable address-level boundary that covers existing invitations, claims and verified address changes. Coordinate its creation and removal with Auth removal and the invitation lifecycle.

### INV-001C (medium)

`docs/ai/RUNBOOK-deletion.md:191; db/m1/02_private_drafts.sql:289-320`

The prescribed address_unknown recovery calls revoke_pilot_invite. That frozen function sets revoked_at without associating the invitation with the open deletion. Once the Auth user is gone, neither the revoked_for check nor the confirmed_email check in the new trigger protects that invitation from ordinary restoration or deletion. The documented recovery therefore fails to establish the promised durable boundary. Reachable with publishing disabled.

**Smallest correction:** Provide a founder-only recovery operation that associates a confirmed historical address with the recorded deletion and ends its unclaimed invitation atomically. Update the runbook to use it.

### INV-002B (medium)

`db/m1/05_end_unclaimed_invitation.sql:79-89; docs/ai/RUNBOOK-deletion.md:187-191`

After Auth removal, any historical invitation with revoked_for equal to the UID is sufficient to return already_revoked. If the account previously changed its verified address, an older recorded address does not establish the final address's disposition. The runbook nevertheless instructs the founder to take no further action. The retry can conceal unfinished invitation recovery. Reachable following premature Auth removal with publishing disabled.

**Smallest correction:** Distinguish a historical revocation from proof that the address at removal was settled. Preserve an explicit unresolved recovery outcome when that proof is unavailable.

### PUB-002G (high)

`scripts/lifecycle/orchestrator.mjs:279,408-453,868-885; docs/ai/RUNBOOK-deletion.md:419-424`

The repeated migration question improves detection but creates no mutual exclusion with cutover. The existing lock covers an individual deletion operation. A handoff can be issued while the project is legacy, then a second founder can begin cutover before the first founder performs manual Auth removal. The handoff remains usable without another migration check or an M1 deletion fence. Reachable during cutover even with publishing disabled.

**Smallest correction:** Require an authoritative project-wide exclusion mechanism coordinated with migration deployment and held through manual Auth removal and completion. Refuse handoff or completion when its validity cannot be established.

### PUB-002H (medium)

`scripts/lifecycle/orchestrator.mjs:931-962,1033-1085`

The final public absence check now precedes interactive migration and cutover questions. A public profile can appear during those questions and the operation can still be recorded complete using the earlier absence result. A resumed verified-complete operation similarly checks the public surface before its migration questions and derives complete from the stored checkpoint. Reachable in the current legacy deletion workflow.

**Smallest correction:** Perform the final public verification after interactive questions and under the cutover exclusion. Derive the completion result from that current verification. Test an exposure change during the final questions for both new completion and completed-inventory resume.

### PUB-002I (medium)

`scripts/lifecycle/orchestrator.mjs:492-525; scripts/lifecycle/report.mjs:65-67`

Execute mode resumes at auth-deletion-recorded or verified-complete by entering verifyPublicly. It can consequently produce the same completion result as verify-public despite having obtained an athlete session. This contradicts the reporting contract in RUNBOOK-deletion.md:433-435 and permits completion through a session-bearing path when an earlier Auth-removal attestation was mistaken. Reachable in the current deletion CLI.

**Smallest correction:** Restrict final completion to verify-public. Refuse session-bearing execution at post-Auth checkpoints and direct the operator to resolve the inconsistent account state.

## What it covered

- Confirmed HEAD is bdbce67f1c72669961a43fd89e32a43e8c85a1e3. Examined the diff against 6877826, prior review, approved specification and amendments.
- PUB-001C: inspected function ACL defaults, PUBLIC revocations, owner checks, membership checks, activation checks and corresponding test assertions. Direct unexpected EXECUTE grants are detected in the reviewed model.
- PUB-001D: inspected effective membership checks and the non-superuser fixture. A legitimate hosted authenticator with appropriately restricted role attributes should be accommodated. A platform role that belongs to the owner, authenticated or pg_write_all_data may instead cause installation refusal. Confidence in these conditional outcomes is high. Confidence in the actual hosted membership graph is low.
- INV-001 and INV-002: traced frozen invitation guards, claim, revocation, participation termination, owner locks, deletion record writes, Auth email lookup, fixture writers and recovery instructions. The ordinary same-address insertion and revocation races are covered by the new tombstone and row-lock logic. The owner-lock helper refuses isolation levels other than READ COMMITTED. Stored addresses remain in a restricted table, with final removal dependent on deletion closure.
- PUB-002E and PUB-002F: traced plan, execute, verify-owner, verify-public, persisted checkpoints, per-operation locking, CLI reporting and handoff instructions. The original contradictory owner-verification completion message is corrected, but the listed completion and cutover defects remain.
- PUB-007B: inspected Docker and local PostgreSQL logging configuration, FATAL SQLSTATE parsing, timeout assertion, unrelated termination controls and missing-log rejection. Both adapters now require server-side evidence of the timeout.
- Inspection included changed tests and relevant unchanged callers and writers. No test result is asserted.

## Limits

- Blocked by external evidence — both founders' approval of the operational expiry contract.
- Blocked by external evidence — actual hosted roles, membership options, ownership, role attributes and effective grants. A hosted catalog inventory and controlled permission checks are required to settle platform-role compatibility.
- Blocked by external evidence — pinned PostgreSQL 17.12 CI results, including both adapter tests and real-server concurrency tests. Local PostgreSQL 17.11 with PGlite support files cannot establish those results.
- Blocked by external evidence — protected, independent approval of the exact SQL release content.
- Blocked by external evidence — publisher credentials, publisher-runtime acceptance and hosted acceptance gates.
- Static review only. No tests, migrations, network requests, credential access, file modifications or delegation were performed. The supplied plan text was reviewed; its external file checksum was not independently recomputed.
