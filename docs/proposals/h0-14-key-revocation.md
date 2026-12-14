# H0-14: a revoked signing key must be refused

Status: **run and closed, 2026-12-14. PASS within the limits below**, after one inconclusive run. See [`h0-h1-results.md`](h0-h1-results.md).
The sequence is kept as the record of what was done.

## What counts

Before any key changes, a **baseline** records that the project lists the local key and that both APIs accept a token signed by it.
After the founder revokes the key, the same requests are sent again.

| Result | Meaning |
| --- | --- |
| **pass** | **On the requests sent**, Storage and the Data API refused the revoked key byte for byte as they refused a key that was never registered, in the words used for a missing key; the key is not in the public key list; Storage answered every other published EC P-256 key ID differently; and requests without a token behaved as before. See what this does not show, below |
| **fail** | Either API still lets the old token through, or accepts a probe signed with a key that was never registered |
| **inconclusive** | Anything else: no answer, server error, rate limit, bad request, expired token, unfamiliar wording, or a key still listed. **It proves nothing** and is not a pass |

A result is refused altogether if the local key, its ID or the run differ from the baseline, so a key swapped by itself cannot
pass. **The baseline is trusted, not authenticated:** someone who changes both the key and the baseline file on this computer
could fake a result. So the founder looks at the `recorded` baseline report before changing any key, and nobody edits
`.env.h0h1` between the two checks.
The report shows each request's status, code and message, with anything long or address-like removed. That filtering is not a
guarantee, so a report is read before it is shared.

The accepted words are those seen on the hosted service. Storage: `signature verification failed`,
`no applicable key found in the JSON Web Key Set`, or, for a key ID it has no key for, `Key for the ES256 algorithm must be one
of type CryptoKey…`. Data API: `PGRST301` with `No suitable key or wrong key type`. Anything else is inconclusive.

**The first run on 2026-12-14 was inconclusive** because Storage used the third wording, which was not listed. Its report is kept.

### Why equal errors are not enough

A service that had lost its keys would also answer a revoked key and an unregistered key alike. So **every other published EC P-256 key ID,
signed with the wrong key, must get `signature verification failed`** from Storage. Published keys of other types are not probed. Read with its public source, that fits Storage finding
those IDs and not finding the revoked one.

The unregistered key is made on the spot and used only to sign these probes. Nothing is registered, and no hosted key changes. The
older anon key is also sent and recorded, but **not judged**: its expected answer is the same as with no token.

### What a pass does not show

No read-only test from outside can show these, and repeating the run would not change that.
- **It covers the requests sent**, not every server, cache or route, now or later.
- **It shows refusal, not the cause.** A fault that produced the same answers would look the same.
- **The published-ID probes do not show that Storage holds the right key material**, only that it answers those IDs differently.
- How Storage chooses a key comes from its public source, which the hosted service need not match.
- The Data API words a wrong signature and an unknown key alike, so that it has the current keys is not shown.

The local tests use a stand-in that only chooses error messages. They check how answers are judged, not how Supabase handles keys.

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
| 8 | Delete the secrets in `.env.h0h1`: `signing-key.json`, `config.json` and `ca.crt`. **Keep the report files**, and keep them out of the repository | Founder |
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

- A pass records that tokens signed by **one revoked test key** were refused on the requests sent, in one Free project, some time
  after the change. It does not measure how fast revocation takes effect, and says nothing about the link-signing key or about tokens issued to real users.
- It does not answer H0-15, how a production publisher's credential is renewed.
