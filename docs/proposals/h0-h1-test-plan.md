# H0 and H1: publisher permissions and the published-photo bucket

Status: **plan only. Nothing has been run on a hosted project.** Running it needs founder approval and the
empty test project in [`nonprod-database-testing.md`](nonprod-database-testing.md), section 3.

| Gate | Question |
| --- | --- |
| **H0** | Can a token be limited to the publisher's few rights, and be stopped quickly? |
| **H1** | Is the published bucket closed to every client write, and readable only one exactly named published photo at a time? |

The files are in [`h0-h1/`](h0-h1/). They model M1 in miniature: one table stands in for `published_media` and the
live rows. Both gates are run again on the real M1 SQL when it exists.

| File | Purpose |
| --- | --- |
| `00-preflight.sql` | Read only. Every row must be `ok` before anything is created |
| `01-setup.sql` | Role, grants, two buckets, five policies, in one transaction |
| `02-verify.sql` | Read only. Lists everything the publisher has |
| `03-stop.sql` | The emergency stop, also test H0-12 |
| `04-cleanup.sql` | Removes it all. Not needed if the project is deleted |
| `mint-test-token.mjs` | Makes one short-lived test token. Refuses `service_role` and more than one hour |

**Checked so far:** all five SQL files ran in a local in-memory PostgreSQL 17 with stand-in Storage tables, and each
policy allowed and refused what it should. That shows the SQL is sound. It says nothing about Supabase's real
roles, Storage or tokens, which is what the gates are for.

## Roles and permissions

| Role | Has |
| --- | --- |
| `h0_publisher` | `SELECT`, `INSERT`, `DELETE` on `storage.objects`, narrowed by policy below; `EXECUTE` on `may_insert`, `may_delete`, `h0_commit`; nothing else |
| `anon`, `authenticated` | Read one named published photo. No write |

| Publisher policy | Allows |
| --- | --- |
| Insert | The operation `object.upload` only, to a `pending`, unexpired copy of an eligible owner |
| Select | The operation `object.delete_many` only, so it can delete but not read, list or sign |
| Delete | `retired` or `abandoned` copies that no page names |

**A difference from Supabase's guide, on purpose.** The
[custom roles guide](https://supabase.com/docs/guides/storage/schema/custom-roles) also runs
`grant anon to <role>`. The publisher would then pass every policy written for `anon`, including reading and signing live
photos, which the specification forbids. The setup grants only what is listed. If Storage does not work without
that grant, **H0 fails**; do not add it.

## Temporary credentials

| Credential | Lifetime | Who holds it |
| --- | --- | --- |
| Signing key, ES256, made only for the test project | Deleted with the project | Ignored local file |
| Publisher token | 15 minutes | Made when needed, never stored |
| Two athlete tokens, random user ids | 15 minutes | Same |
| Publishable key of the test project | Deleted with the project | Ignored local file |

- The athlete tokens are made with the same key, so stage 1 needs no real inboxes.
- According to the [signing-key guide](https://supabase.com/docs/guides/auth/signing-keys), a **standby** key's tokens are
  not accepted. The imported key must be rotated in as the current key, at least 20 minutes after import.
- **Whoever holds the signing key can make a `service_role` token.** That is acceptable in an empty project only. It is
  also the main open question of H0: see H0-15.

## How each test counts

Each row is one request with a recorded status, body and timestamp, followed by a check of the database and the
photo's SHA-256. The status alone proves nothing: Storage can answer 200 to a delete that removed nothing.

Every refusal needs its **positive control**: the same request, as a signed-in user in `h1-control`, must succeed.
Otherwise the refusal may be a mistake in the test.

Fixtures: one photo each in state pending, pending-expired, pending with an ineligible owner, live, retired and
abandoned. Expected results use these names.

## H0 tests

| # | As the publisher | Expected |
| --- | --- | --- |
| 1 | Call `h0_commit` with an unknown id | Accepted, answers `refused`. The token works |
| 2 | Upload to the pending path, `upsert: false` | Stored, hash matches |
| 3 | Upload to the expired, ineligible, live, retired and an unknown path | Refused, nothing stored |
| 4 | Upload again to the pending and live paths, with `upsert` false and true | Refused, bytes unchanged |
| 5 | `h0_commit` on the uploaded copy; the same as `anon`, an athlete and with no file present | `live`; then refused each time |
| 6 | Download, info, transform, sign, bulk sign, list and list v2, on every state | Refused, or an empty list |
| 7 | Delete pending and live; delete retired and abandoned | Still there; then gone |
| 8 | Create a signed upload URL; copy; move; replace; resumable upload; S3 upload | Refused |
| 9 | Any of these in `h1-control`; create, change, empty or delete a bucket | Refused |
| 10 | Read `h0_canary` and `h0h1.copies`; every other function; GraphQL; the Auth admin API | Refused |
| 11 | Use an expired token | Refused by Storage and the Data API |
| 12 | Run `03-stop.sql`, then repeat 1 and 2 with an unexpired token | Refused within 60 seconds by both. Athletes unaffected |
| 13 | A token with an unknown key, an edited role, or `alg: none` | Refused |
| 14 | Rotate to a new key and revoke the old one | Old tokens refused; time recorded |
| 15 | **On paper:** how production renews the token without the signing key on the app host | A written method a founder accepts |

**H0-15 has no known answer yet.** The options to judge are: a founder makes a token by hand at a fixed interval; or a
separate, minimal service holds the key. Test 12 gives either one a fast stop that does not sign athletes out.

## H1 tests

Run each as `anon`, as the owner and as another athlete, unless stated.

| # | Request | Expected |
| --- | --- | --- |
| 1 | Upload to a new, pending, live and retired path, including in the owner's own folder; `upsert` false and true | Refused, bytes unchanged |
| 2 | Replace, delete, move out, move in, copy in, resumable upload, S3 upload | Refused, bytes unchanged |
| 3 | Create a signed upload URL, owner included | Refused |
| 4 | Download and sign the live photo by its exact name, then open the signed URL | Works, hash matches |
| 5 | The same for pending, retired and abandoned photos, and for a name that never existed | Refused, and **all answers identical**, so nobody learns which exist |
| 6 | List and list v2 of the root, the owner's folder and `hero/`, with and without search | No name returned. The control bucket does return names |
| 7 | Bulk sign, info, transform | Refused |
| 8 | The public URL of the live photo | Refused, the bucket is private |
| 9 | Set `published = false`, then download and sign again | Refused at once. Links already issued are H2's question |
| 10 | Read `storage.objects` through the Data API | Refused |

## Fail closed

A gate **passes only if every row gives its expected result and every control succeeds.** Anything else, including a timeout, an
unexplained status, a skipped row or a changed `02-verify.sql` output, counts as a failure.

On any unexpected access: run `03-stop.sql`, save the evidence, empty the buckets, and stop. Do not adjust a policy and
carry on; a change is reviewed and the whole gate is run again.

| Result | Consequence |
| --- | --- |
| H0 1 to 14 fail | No scoped publisher. Founders choose between the options in the proposal. Publishing stays off |
| H0 1 to 14 pass, 15 unanswered | **Conditional.** Build against it, but approve no production credential |
| H1 fails on a write | The bucket design is wrong. Nothing is built on it |
| H1 fails only on listing | Founders decide whether listing is acceptable, as the specification says. Until then, a failure |

Passing both allows building the publisher. It does not approve production, draft photo access (H1-D) or publishing.

## Steps and cleanup

1. Preflight, setup, verify. Save the verify output. It should show only what the tables above list; one extra
   membership held by the role that ran the setup is normal.
2. Make the tokens, load the fixtures, run H1, then H0. Tests 12 to 14 go last because they break the publisher.
3. Save results without tokens, keys, signed URLs or the project reference.
4. Delete the project, or empty both buckets in the dashboard and run `04-cleanup.sql`, which must answer `clean`.
5. Delete the local key file.

The script that sends these requests is not written. It is the next step after this plan is approved, and needs no hosted
access to write.
