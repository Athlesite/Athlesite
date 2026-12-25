# The publisher

The trusted program that turns a reviewed draft into the public page, and removes public photo copies nobody needs any more.

**LOCAL ONLY AND UNACCEPTED.** It starts only against `http://127.0.0.1:<port>`, takes only the keys the local
backend makes for itself, and has never touched a hosted project. One review by Claude found ten defects in it and in
`db/m1/09_photo_cleanup.sql`, corrected since; Codex has given no verdict. The role, bucket and policies it needs exist only in
`scripts/publisher/local-platform.mjs`. Founders decide the real ones.

## What one publish does

```
Studio ──(athlete's token, five reviewed values)──▶ publisher ──▶ Auth, Data API, Storage ──▶ PostgreSQL
```

| Step | Identity | What |
| --- | --- | --- |
| 1 | Athlete | Who is this? Only the token says |
| 2 | Publisher | `publication_status`: already published, over, or under way? Not answered: nothing is begun |
| 3 | Athlete | `begin_publication`, only when no attempt is open. The database checks eligibility and the exact revisions |
| 4 | Athlete reads, publisher stores | The private photo, checked against the reviewed SHA-256, stored once at the place the database named |
| 5 | Publisher | `commit_publication`, always with the same id, at most twice |
| 6 | Publisher | `publication_status` again. **Only its answer is reported** |

| Outcome | HTTP | Meaning |
| --- | --- | --- |
| `published` | 200 | The database says committed. `stillPublished` says whether it is still up |
| `refused` | 409 | This review can never be published. Review again |
| `unknown` | 202 | Not known, perhaps with what stood in the way. Ask `/v1/check` with the same values. Never a new attempt |
| `unknown`, `SIGN_IN` | 401 | Signed out. That says nothing about an attempt under way |
| `unknown` | 503 | Too much at once, or stopping. Nothing was begun for this request |
| `refused`, `REQUEST` | 400 | Not the five values, so it names no review |

`refused` is final: the database said that the reviewed draft or page has moved on, and revisions only go up. **Anything that can change back is
`unknown`**, such as publishing switched off, a name taken, or too many tries, because the same review sent from another tab may still go through.

It keeps nothing between requests, so it may be killed at any moment and several may run at once. One review is published once at most,
because a commit needs the live page at the reviewed revision and raises it. That holds in the database, not in this program.

`POST /v1/check` never begins an attempt. It finishes one that is open.

## What it can reach

Its database role runs nine functions and no table of ours: `commit_publication`, `publication_status`, `publisher_may_insert`,
`publisher_may_delete`, `sweep_owners`, `sweep_list`, `sweep_report`, `sweep_mark`, `publisher_access_problems`. In Storage it may store at the place of an open attempt, and delete what
cleanup may delete. It has no database connection, cannot begin an attempt itself, and cannot read a draft photo without the athlete's token.

**At every start the database compares what its role was given with that list** (`publisher_access_problems`), and any difference stops the program. A
right granted while it runs is found at the next start.

| What a wrong right would allow | What is checked |
| --- | --- |
| Publishing alone, changing a page, reading private data | Every function, table, view, sequence, column and schema outside the list; that nobody else may use the listed ones through "everyone" |
| Reaching other photos | Storage: exactly read, add and delete, row-level security on, and the three opening policies word for word |
| Going around the rules | Superuser, exemption from row-level security, creating roles or databases, ownership, membership in any role |
| Passing rights on | `WITH GRANT OPTION`, handing out the role, later default grants |
| Anything else given to the role by name | Any kind of object: system tables and server file functions, parameters, large objects, tablespaces, foreign servers |
| Not working | A missing right, and a restrictive Storage policy that applies to it, unless it only closes one other bucket |

**Not checked, and assumed instead:**

- *What PostgreSQL lets everyone do* (`pg_catalog`, `information_schema`), and rights on settings given to everyone. Refusing it would refuse every database. The key reaches the Data API and
  Storage only, not SQL, so nobody may expose those schemas there or widen what "everyone" may do in them.
- *Storage's own functions* in the schema `storage`, when `supabase_storage_admin` owns them. They come with the platform.
- *Functions of triggers* that everyone may run. Only SQL could use one, by making a table of its own.
- *What the nine functions and the tables' triggers and rules do inside.* The owner can replace them. That is what reviewing SQL is for.
- **Look at this by hand on a hosted project:** *settings attached to the role* (`pg_db_role_setting`). The Data API applies them to every request, and
  `session_replication_role = replica` would switch most triggers off. Only `statement_timeout` belongs there.
- *Superusers, and other roles that were given a listed function by name.* Granting needs an
  administrator; the last is found by `private.unexpected_callers()` when publishing is switched on, and not after that.

An extension installed in the schema `public` makes the check refuse, because everyone may run its functions. Move the extension; do not loosen the check.

**Its requests go straight to the platform** (`direct.mts`): no proxy, no redirect, no other address. It does not start when Node is set to use a proxy.

**Limits:** 5 seconds for a request to arrive, 64 read at once with the oldest making room, 32 worked on, 4 for one account. It does not count
requests by address: that belongs to whatever stands in front of it when it is hosted, and is not built.

## Running it on this computer

```bash
# 1. the local backend, with the publisher as a program of its own on port 54330
node --import ./scripts/register-alias-resolver.mjs scripts/studio-lab/local-backend.mjs --publisher 54330
# 2. the publisher (the file is made by step 1, gitignored, and worthless once that stops)
node --env-file=.studio-lab-local/publisher.env services/publisher/main.mts serve
```

The Studio that uses it in a browser is not in this branch.

Without `--publisher` the backend runs the publisher inside itself. `--postgres` uses a throwaway PostgreSQL 17 instead of PGlite
(`ATHLESITE_POSTGRES_TESTS=1`, and Docker or `ATHLESITE_LOCAL_PG_BIN`).

| Setting | Meaning |
| --- | --- |
| `PUBLISHER_API_URL` | The platform, on this computer only |
| `PUBLISHER_API_KEY` | The public key |
| `PUBLISHER_ROLE_KEY` | The publisher's own secret. Never logged |
| `PUBLISHER_PORT` | 0 picks a free one |
| `PUBLISHER_ALLOWED_ORIGINS` | Pages that may call it. None unless listed |
| `PUBLISHER_CLEANUP` | `report` (default) or `delete` |

## Cleanup

`node --env-file=.studio-lab-local/publisher.env services/publisher/main.mts cleanup` looks once and ends. It exits with 1 when anything is
unsettled; running it again is always safe.

**It deletes nothing until two locks are opened:** `PUBLISHER_CLEANUP=delete`, and `private.set_media_cleanup(true, <replaced>, <unpublished>, <withdrawn>, <late bound>)`
in the database, which refuses to be switched on without the first three times. **How long photos are kept is not decided**:
[`photo-retention-options.md`](../../docs/proposals/photo-retention-options.md).

`report` changes nothing at all: no photo, no record, no line in the log.

- A photo is kept while it belongs to a page, an open attempt or any draft, when its end is not known, and for the whole retention time.
- The database decides, Storage's policy asks it again at the moment of deleting, and the database then looks whether the photo is gone.
- "Gone" means that Storage's own record of the photo is gone. Whether the bytes always go with it on a hosted project is **not verified**.
- A closed record is never looked at again, so a late bound that is too short could leave a copy behind unnoticed (gates H3 and H4).
- When Storage refused the deletion or its answer was lost, nothing is recorded. The next run looks again.
- If row-level security could hide a photo from the owner of these functions, they stop with an error instead of calling it deleted.
- An attempt that ended can never be opened again, and a new one gets a new name. So a photo that may go cannot come back into use.
- A copy that arrives late is found and removed by a later run. A record is closed (`purged`) only once the late bound is known and past.
- Private draft photos are out of its reach. Nothing cleans those up yet.
- Every step is in `private.media_cleanup_log`, which can only be added to and names no athlete or path.

## Tests

| File in `scripts/publisher/` | What | Needs |
| --- | --- | --- |
| `publisher.test.mjs` | Settings, paths, answers, the order of steps | nothing |
| `cleanup-sql.test.mjs` | Cleanup, one connection | PGlite |
| `publisher-postgres.test.mjs`, `cleanup-postgres.test.mjs` | Programs killed, answers lost, races, two tabs at once, the role's limits | PostgreSQL 17 |

`scripts/studio-lab/local-backend*.test.mjs` test the local backend itself, with the publisher behind it.

What none of them shows: a browser, and real Supabase Auth, Data API and Storage. The last three are imitated by the local backend.
