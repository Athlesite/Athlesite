# Independent review of the M1 publishing work, commit `f691de3`

> **UNACCEPTED REVIEW EVIDENCE.** The verdict is REVISE. This record approves nothing.

Date: 2026-12-22. Codex CLI (gpt-6.2-sol, high effort), one round, read-only and static. It ran no tests and
contacted nothing. The findings are the reviewer's own words. What was done about them is in
`m1-publishing-amendments.md`, section 5.

## Summary

INV-001B — unresolved. INV-001C — unresolved. INV-002B — unresolved. PUB-001E — blocked by external evidence. PUB-002G — blocked by external evidence. PUB-002H — verified. PUB-002I — verified. The invitation-address protection still has gaps in account restoration and overlapping deletions. The current deletion CLI successfully blocks destructive operations, handoff and completion pending cutover exclusion.

## Findings

### INV-001B-1 (high)

`db/m1/05_end_unclaimed_invitation.sql:169-187`

The Auth trigger handles UPDATE only. Open a deletion for UID A, remove its Auth row, and restore that UID with a different verified address that already has an unclaimed invitation. INSERT does not invoke the trigger. Remove the restored account, and another account can claim that invitation through db/m1/02_private_drafts.sql:418-438. The earlier settlement timestamp also survives. This is an incomplete fix introduced since bdbce67, reachable after M1 installation without enabling publishing.

**Smallest correction:** Handle verified addresses on Auth INSERT using the same owner-lock protocol. Add a regression test covering restoration of an existing UID, subsequent removal and attempted admission through the new address.

### INV-001C-1 (medium)

`db/m1/05_end_unclaimed_invitation.sql:90-102,141-145,231-240`

An address can be associated with only one deletion. Open deletion A, remove A's Auth row, create account B with the same address, and open deletion B while A remains open. The helper preserves revoked_for=A but records B as settled. After B is removed, its association with the address is unavailable. Closing A would permit restoration of the invitation despite B remaining open. The single-reference design predates bdbce67, but the new settlement marker and recovery operation incorrectly certify B's settlement. The loss of association is reachable after M1 installation. Readmission requires closure of A, which is an external implementation dependency.

**Smallest correction:** Record an association between each open deletion and every address it has settled. Retain the invitation restriction until all associated deletions are closed. Test two simultaneously open deletions for the same address.

### INV-002B-1 (medium)

`db/m1/05_end_unclaimed_invitation.sql:131-145`

A previously settled account can acquire a non-null verified address that fails the invitation address check. The helper returns address_unknown but retains its old address_settled_at. Once the account is removed, another invocation returns already_settled. The fixture explicitly supports malformed confirmed addresses at scripts/m1-publishing-suite.mjs:1421-1424 but does not test this transition. This is a regression introduced by the new timestamp, reachable after M1 installation. Hosted acceptance of such an address remains unverified.

**Smallest correction:** Invalidate the current deletion's settlement marker when a newly verified address cannot be settled. Test a previously settled account changing to such an address, followed by Auth removal and retry.

### INV-001C-2 (low)

`docs/ai/RUNBOOK-deletion.md:193-196`

The runbook says none means the address was recorded as ended and another invocation will return already_revoked. However, db/m1/05_end_unclaimed_invitation.sql:105-111 also returns none when another account holds a claimed invitation, leaving it untouched. The test at scripts/m1-publishing-suite.mjs:1279-1286 confirms that the other account remains eligible. This documentation error remains from bdbce67 and is reachable after M1 installation.

**Smallest correction:** Document the claimed-by-another-account outcome explicitly. Prefer a distinct result so the founder can distinguish a durable ended invitation from an existing claim that was deliberately preserved.

### PUB-002G-1 (low)

`scripts/lifecycle/orchestrator.mjs:522-525; scripts/lifecycle/report.mjs:45-48`

Resuming plan at inventory-ready or a later checkpoint skips proveProjectIsLegacy and returns a plan without the cutover refusal. The report consequently instructs the founder to rerun execute to perform deletion, although the real CLI cannot satisfy the new exclusion requirement. The new global block makes this existing instruction misleading. Reachable now. Execute remains safely refused.

**Smallest correction:** Include the current cutover-block status in resumed plan reports. Add a test using an existing inventory and an absent cutoverExclusion port.

## What it covered

- Confirmed the clean checkout at f691de37f5409a1dcc4632d97c8d9c469a4d090e. Examined the diff against bdbce67, the previous review, amended specification, amendment claims and relevant runbook sections.
- Traced invitation claiming, direct founder edits, participation revocation, deletion opening and reopening, address settlement, Auth updates and Auth removal. Inspected the unchanged invitation guards and eligibility functions.
- Examined the new SECURITY DEFINER trigger, its empty search path, restricted execution grants, owner-lock ordering, isolation requirement and foreign-key references. The inspected callers hold the owner lock and ordinarily read Auth or acquire foreign-key key-share locks. Compatibility with hosted Auth indexes and transaction behavior remains unproven.
- The settlement operation is restricted to the founder-controlled database role. Its refusal paths raise exceptions that roll back changes, including a deletion record inserted during recovery. Recovery of an unknown UID necessarily depends on external identity evidence, as the runbook acknowledges.
- PUB-001E conditionally verified in the repository model. The checks detect BYPASSRLS on the three named API roles, disabled RLS on both deletable tables and memberships of anon or authenticated. A legitimate hosted platform membership may cause installation refusal, as documented. Confidence in these conditional outcomes is high. Confidence in the actual hosted role configuration is low.
- PUB-002G's destructive-operation block is effective in the actual CLI because it supplies no cutoverExclusion implementation. Inspected unpublish, media deletion, profile deletion, Auth handoff, checkpoint recording and completion paths. The initial local inventory may still be written. The CLI cannot prevent independent dashboard actions.
- PUB-002H verified by tracing both new completion and completed-inventory resume. Each obtains a fresh anonymous exact-slug public RPC result after its final questions. PUB-002I verified by tracing all four modes and the reporting function.
- Statically inspected regression-test assertions. The added tests would detect removal of the ordinary address-change trigger, settlement operation, isolation of the usual recovery cases, role checks, cutover guard, final public-check ordering and execute-mode completion prohibition. The identified address-restoration and overlapping-deletion scenarios are missing.

## Limits

- Blocked by external evidence — Supabase Auth trigger privileges, actual Auth indexes and row-lock modes, role attributes, membership options, effective grants and API transaction isolation. The repository fixture has only a primary-key index on auth.users.
- Blocked by external evidence — hosted Auth compatibility. The trigger takes the owner lock even for an account without an open deletion. At isolation levels other than READ COMMITTED it raises SQLSTATE 25000. Trigger permission errors, deadlocks or other exceptions also abort the enclosing Auth transaction. Hosted tests must exercise ordinary signup confirmation, admin-confirmed creation, email changes, soft deletion and concurrent participation or deletion operations, observing API responses and committed database state.
- Blocked by external evidence — pinned PostgreSQL 17.12 CI results, protected independent SQL release approval, publisher and sweeper implementations and credentials, hosted acceptance, cutover exclusion, deletion closure, complete account removal on M1 and the acknowledged M1b candidate mismatch.
- The specification references docs/proposals/account-deletion-invitations.md, which is absent from this checkout. Reviewed the invitation requirement stated in the specification and the documented founder decision.
- docs/ai/NOW.md is stale relative to the reviewed commit. Current repository state was established from Git and the implementation.
- Static review only. No tests, migrations, network calls, credential access, file edits or delegation were performed. The supplied plan text was reviewed without accessing its external path or independently recomputing its checksum.
