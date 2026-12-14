# H0 and H1: publisher permissions and the published-photo bucket

Status: **run on a disposable project, 2026-12-14. H0 and H1 are CONDITIONAL.** Results and history: [`h0-h1-results.md`](h0-h1-results.md).
The plan below is kept as the description of the tests. Another run needs new founder approval.

| Gate | Question |
| --- | --- |
| **H0** | Can a token be limited to the publisher's few rights, and be stopped quickly? |
| **H1** | Is the published bucket closed to every client write, and can a photo be seen only through a signed link to one exactly named published photo? |

The SQL is in [`h0-h1/`](h0-h1/) and the program that runs the tests is in `scripts/hosted-tests/h0-h1/`. The SQL models M1 in miniature: one table stands in for `published_media` and the
live rows. Both gates are run again on the real M1 SQL when it exists.

| File | Purpose |
| --- | --- |
| `00-preflight.sql` | Read only. Every row must be `ok` before anything is created |
| `01-setup.sql` | Role, grants, three buckets, five policies, in one transaction |
| `02-verify.sql` | Read only. Lists everything the publisher has |
| `03-stop.sql` | The emergency stop, also test H0-12 |
| `04-cleanup.sql` | Removes it all. Not needed if the project is deleted |
| `run.mjs` | Runs all of the above and the tests, and writes the report. Cannot run without a founder's settings file |

**Checked so far:** all five SQL files ran in a local in-memory PostgreSQL 17 with stand-in Storage tables, and each
policy allowed and refused what it should. That shows the SQL is sound. It says nothing about Supabase's real
roles, Storage or tokens, which is what the gates are for.

The runner was tested against a local stand-in that executes this SQL. It passes a correct project and fails more than 30
deliberately broken ones, such as a missing operation check, a readable private photo or a stop that does nothing.
`npm test` repeats this. **Not exercised yet:** its database connection, and how the real services word their answers. The
first real run may therefore fail for harmless reasons. It is then corrected and repeated, never waved through.

## It cannot change the wrong project

Four independent checks stand before the first change:

1. **Settings.** The project must be named twice, differ from the three existing projects, and own the database address.
2. **`run` proves the project is empty:** no accounts, tables, buckets, photos or migration history. All three existing
   projects have a migration history, so this stops the run even if every setting was wrong.
3. **Every later command proves it is the same project,** by a random mark that only this folder's run left there. Cleanup
   and the key test also require that nobody has used the project since.
4. Both proofs run in a **read-only transaction**, so the database itself refuses a change.

`npm test` checks that on a project in use, no command sends any other statement or any web request, even when the
settings accept it.

## Roles and permissions

| Role | Has |
| --- | --- |
| `h0_publisher` | `SELECT`, `INSERT`, `DELETE` on `storage.objects`, narrowed by policy below; `EXECUTE` on `may_insert`, `may_delete`, `h0_commit`; nothing else |
| `anon`, `authenticated` | Make a signed link to one named published photo. No direct download, no write. Why: [`published-photo-links.md`](published-photo-links.md) |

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

Every refusal needs its **positive control**: the same kind of request must succeed where it is allowed. Otherwise the
refusal may be a mistake in the test. Only an answer that is about permission counts. "Already exists", "bad request" and
"no such address" do not. The two exceptions are the Auth admin API and emptying a bucket, which Supabase allows only
with the secret key. They cannot be shown to work here, so there only an explicit 401 or 403 counts.

Fixtures: one photo each in state pending, pending-expired, pending with an ineligible owner, live, retired and
abandoned. Expected results use these names.

## H0 tests

| # | As the publisher | Expected |
| --- | --- | --- |
| 1 | Call `h0_commit` with an unknown id | Accepted, answers `refused`. The token works |
| 2 | Upload to the pending path, `upsert: false` | Stored, hash matches |
| 3 | Upload where one condition is broken and no file is in the way: expired, ineligible owner, live, retired, abandoned, already named by a page, and an unknown path | Refused, nothing stored |
| 4 | Upload again to the pending and live paths, with `upsert` false and true | Refused, bytes unchanged |
| 5 | `h0_commit` on the uploaded copy; the same as `anon`, an athlete and with no file present | `live`; then refused each time |
| 6 | Download, info, transform, sign, bulk sign, list and list v2, on every state | Refused, or an empty list |
| 7 | Delete pending and live; delete retired and abandoned | Still there; then gone |
| 8 | Create a signed upload URL; copy; move; replace; resumable upload; S3 upload | Refused |
| 9 | Any of these in `h1-control`; create, publish or empty a bucket; **delete an empty bucket** | Refused, and the empty bucket is still there. Storage says "not empty" before it checks permission, so a bucket with files proves nothing. Setup shows the same request deleting a bucket just as empty and private for a user who may, and `02-verify.sql` shows that the publisher has no right on buckets at all |
| 10 | Read `h0_canary` and `h0h1.copies`; GraphQL; the Auth admin API. `02-verify.sql` shows that it may execute no other function | Refused |
| 11 | Use an expired token | Refused by Storage and the Data API |
| 12 | Run `03-stop.sql`, then repeat 1 and 2 with an unexpired token | Refused within 60 seconds by both. Athletes unaffected |
| 13 | A token with an unknown key, an edited role, or `alg: none` | Refused |
| 14 | Rotate to a new key and revoke the old one | Old tokens refused; time recorded |
| 15 | **On paper:** how production renews the token without the signing key on the app host | A written method a founder accepts |

**H0-15 has no known answer yet.** Four options are compared in
[`h0-15-credential-renewal.md`](h0-15-credential-renewal.md). Test 12 gives all of them a fast stop that does not sign
athletes out.

## H1 tests

Run each as `anon`, as the owner and as another athlete, unless stated.

| # | Request | Expected |
| --- | --- | --- |
| 1 | Upload to a new, pending, live and retired path, including in the owner's own folder; `upsert` false and true | Refused, bytes unchanged |
| 2 | Replace, delete, move out, move in, copy in, resumable upload, S3 upload | Refused, bytes unchanged |
| 3 | Create a signed upload URL, owner included | Refused |
| 4 | Sign the live photo by its exact name and open the link. Then download it directly, at both addresses, and ask with `HEAD` | The link works and its hash matches. Every direct request is refused |
| 5 | Sign and download pending, retired and abandoned photos, and a name that never existed | Refused, and **all answers identical**, so nobody learns which exist |
| 6 | List and list v2 of the root, the owner's folder and `hero/`, with and without search | No name returned. The control bucket does return names |
| 7 | Bulk sign, info, transform | Refused |
| 8 | The public URL of the live photo | Refused, the bucket is private |
| 9 | Set `published = false`, then sign and download again | Refused at once. Whether a link made earlier still opens is recorded, not judged: it is expected to, and H2 measures for how long |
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
| H1 passes but something was untested | **Conditional.** Test it on production's plan before relying on it |
| H1 fails on a write | The bucket design is wrong. Nothing is built on it |
| H1 fails only on listing | Founders decide whether listing is acceptable, as the specification says. Until then, a failure |

Passing both allows building the publisher. It does not approve production, draft photo access (H1-D) or publishing.

## Steps and cleanup

All commands are `node scripts/hosted-tests/h0-h1/run.mjs <command>`. Settings, the test key and results stay in
`.env.h0h1/`, which git ignores.

| Step | Command | Who |
| --- | --- | --- |
| 1. Make the settings folder and a new test signing key | `init` | Claude |
| 2. Create the project and fill in the settings | [`h0-h1-founder-checklist.md`](h0-h1-founder-checklist.md) | Founder |
| 3. Check the settings without connecting | `check --project <ref>` | Claude |
| 4. Preflight, setup, H1, H0 and the final stop | `run --project <ref>` | Claude, after a founder says go |
| 5. Only to run again: remove everything | `cleanup --project <ref>` | Claude |
| 6. H0-14, the revoked key is refused. A **baseline comes first**; change no key without it | [`h0-14-key-revocation.md`](h0-14-key-revocation.md) | Claude, then founder, then Claude |
| 7. Delete the project, then the secret files in `.env.h0h1/`. **Keep the reports** | dashboard | Founder |

- Cleanup needs the first key, so it comes before step 6 or not at all. H0-14 needs the finished run's photos, so do not
  clean up before it.
- It needs the `pg` database client, installed in the ignored folder, not in the app:
  `npm install --prefix .env.h0h1 --ignore-scripts --save-exact pg@8.16.3`. This is its first use and needs approval.
- The first unexpected access ends the run. The publisher is switched off at the end of every run, over a new connection if
  the first is lost, and on Ctrl+C. If that cannot be confirmed, the runner says so. Then run `stop --project <ref>` or
  delete the project. Its tokens last at most 15 minutes in any case.
- The report holds statuses only: no token, key, link or project reference.
- **Untested is reported as untested, never as passed.** Image resizing needs the Pro plan. The S3 address accepts a user's
  token only together with the project's older `anon` key, so it is tested if that key is supplied. If GraphQL is off, it
  is listed too.
