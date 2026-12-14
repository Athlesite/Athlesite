# H0-14: a revoked signing key must be refused

Status: **prepared locally. Running it needs separate founder authorization.** It runs only in the disposable project that
already passed the H0/H1 run, before that project is deleted.

## What counts

Before any key changes, a **baseline** records that the project lists the local key and that both APIs accept a token signed by it.
After the founder revokes the key, the same requests are sent again.

| Result | Meaning |
| --- | --- |
| **pass** | Storage **and** the Data API each say no key matches the token, **byte for byte as they answer a key that was never registered**; the key has left the project's key list; Storage answers every still-published key ID differently; and both still answer requests without a token and with the older anon key as before |
| **fail** | Either API still lets the old token through |
| **inconclusive** | Anything else: no answer, server error, rate limit, bad request, expired token, unfamiliar wording, or a key still listed. **It proves nothing** and is not a pass |

A result is refused altogether if the local key, its ID or the run differ from the baseline, so a key swapped by itself cannot
pass. **The baseline is trusted, not authenticated:** someone who changes both the key and the baseline file on this computer
could fake a result. So the founder looks at the `recorded` baseline report before changing any key, and nobody edits
`.env.h0h1` between the two checks.
The report shows each request's status, code and message, with anything long or address-like removed.

The accepted words are those seen on the hosted service. Storage: `signature verification failed`,
`no applicable key found in the JSON Web Key Set`, or, for a key ID it has no key for, `Key for the ES256 algorithm must be one
of type CryptoKey…`. Data API: `PGRST301` with `No suitable key or wrong key type`. Anything else is inconclusive.

**The first run on 2026-12-14 was inconclusive** because Storage used the third wording, which was not listed. Its report is kept.

### Why equal errors are not enough

A service that had lost its keys would also answer a revoked key and an unregistered key alike. So two more things are required:
- **Every published key ID, signed with the wrong key, gets `signature verification failed`.** Storage can only say that after
  finding a key for the ID, so its current key list is loaded, and the revoked ID is not in it.
- **The older anon key is still accepted**, so tokens are still being verified.

The unregistered key is made on the spot and used only to sign these probes. Nothing is registered, and no hosted key changes.

### What a pass still cannot show

- The Data API words a wrong signature and an unknown key alike. That it has the **current** keys cannot be shown without a token
  signed by one, and only Supabase holds those. A pass shows that it does not accept the revoked key, not why.
- How Storage chooses a key is read from its public source, which the hosted service need not match.

## Checking the project, every time

The runner proves the project itself: by the settings, the protected list, and the mark left by the finished run. In the
dashboard, the founder checks **before each click**: the page says `h0h1-disposable`, and the 20 letters in the address bar equal
`projectRef` in the settings. If not, close the tab. **A key change in any other project is a security incident.**

## Sequence

| # | Step | Who |
| --- | --- | --- |
| 1 | `run.mjs rotation-baseline --project <ref>`. It must answer `recorded`. If not, stop: change no keys | Claude |
| 2 | **Settings > JWT signing keys > Create standby key**. Let Supabase generate it: do **not** import a file | Founder |
| 3 | Wait 20 minutes, then **Rotate key** | Founder |
| 4 | On the key that is now *Previously used* **and has the ID `signingKeyId`**, choose **Revoke** | Founder |
| 5 | Wait 20 minutes, so cached key lists catch up | Both |
| 6 | `run.mjs rotation --project <ref>`. If inconclusive only because the key is still listed, wait and run it once more | Claude |
| 7 | Save the result, then delete `h0h1-disposable` in the dashboard | Founder |
| 8 | Delete the secrets in `.env.h0h1`: `signing-key.json`, `config.json` and `ca.crt`. **Keep the report files**, which hold no secrets | Founder |
| 9 | Resume Runtime Acceptance and check that it shows healthy and lists 23 migrations | Founder |

Steps 1 and 6 only read. Do **not** run `cleanup` first: the check needs the finished run's photos, and cleanup needs the old key.

**If something goes wrong:** revocation can be undone in the dashboard by moving the key back to standby, and nothing real depends
on this project. Deleting the project ends everything, but then H0-14 stays untested.

## Why the key changes are done by hand

Supabase's Management API can create, rotate and revoke signing keys, and an access token can be limited to one project with only
the **Auth signing keys** permission. So automation is possible without an account-wide token. It is not recommended here:

| | By hand | With a limited token |
| --- | --- | --- |
| Founder actions | Three key actions, each after checking the project | Create the token, save it to a file, revoke it afterwards |
| New secret on the computer | None | A token that can change that project's keys |
| Mistake that could reach a real project | Clicking in the wrong tab, guarded by the check above | Choosing the wrong project when creating the token |
| Extra code to write and review | None | The key calls |

## Limits

- It shows that revocation works for **one test key** in one Free project, shortly after the change. It does not measure how fast
  revocation takes effect, and says nothing about the link-signing key or about tokens issued to real users.
- It does not answer H0-15, how a production publisher's credential is renewed.
