# Studio slice 3a: a local, password-signed-in Studio (no hosted project)

Branch `claude/studio-slice2-lab`, after the polish commit `47d39a8`. Local only: no push, no merge, no Supabase, no hosted
request of any kind, no SQL, no Auth setting, no real account. Hosted mode is not built and cannot be switched on.

Founder decision D1: a strictly development-only password sign-in, for fictional accounts only, never in production, never
touching the app's e-mail-code sign-in.

## What it is

`/studio-lab/studio?draft=local` shows the Studio signed out, with a sign-in card. Signing in with one of two fictional local
athletes loads that athlete's private draft through the B2 draft editor and the Studio adapter, exactly as in the mock lab,
but over a real sign-in library and real SQL.

| Piece | File |
| --- | --- |
| The backend: real PostgreSQL 17 (PGlite) with the 11 frozen base migrations and the 2 frozen M1 files; stand-in Auth (password, refresh, user, logout); CORS for pages on this machine only; `/__lab/` controls (end a session, change a draft from "another tab") | `scripts/studio-lab/local-backend.mjs` |
| Puts one fictional athlete's email or password on the clipboard without showing it | `scripts/studio-lab/local-clip.mjs` |
| Which backend the lab may use, failing closed | `src/dev/studio-lab/local/config.ts` |
| Reads the lab's settings file (server, development page only) | `src/dev/studio-lab/local/settings-file.ts` |
| The lab's own client, session and single guarded fetch | `src/dev/studio-lab/local/lab-client.ts` |
| Masked sign-in form | `src/dev/studio-lab/local/SignInPanel.tsx` |
| The signed-in lab (sign-in, sign-out through the editor's own check) | `src/dev/studio-lab/local/LocalLab.tsx` |
| The route branch | `src/app/(dev)/studio-lab/studio/page.tsx` |

Run it from the repository root:

```
node --import ./scripts/register-alias-resolver.mjs scripts/studio-lab/local-backend.mjs     # starts on 127.0.0.1:54329
node scripts/studio-lab/local-clip.mjs A password                                              # then paste into the form
```

## Safeguards

- **Configuration.** One gitignored file, `.studio-lab-local/settings.json`, holds exactly a mode, an address and a key, written
  by the backend. The lab never reads `NEXT_PUBLIC_SUPABASE_*` (it only refuses an address equal to it). It refuses: a missing,
  malformed or extended file; any mode but `local` (`hosted` is refused by name); any address that is not
  `http://127.0.0.1:<port>` or `http://localhost:<port>` (no credentials, path, query, other host, a Supabase host dressed as
  local); a key that is a secret or a signed token; any `STUDIO_LAB_*` variable (a second source is ambiguity). A refusal is a
  fixed sentence that repeats nothing it was given.
- **One fetch.** The library, the token check, the draft reads and the draft saves all go through `onlyTo(origin, fetch)`, which
  refuses any other address before sending. The draft layer is given the address and key explicitly for all three of its
  requests: without that, each falls back to the app's `NEXT_PUBLIC_SUPABASE_*` (`draft-backend.ts`).
- **Own session.** `sessionStorage` under its own key: never the app's cookies, never `proxy.ts`'s session. Each connection has
  its own `creations` map, because the editor shares one identity observer per map.
- **Only fictional athletes.** The sign-in refuses, before anything is sent, any address that is not `lab-a|b-<12 hex>@example.test`.
- **Passwords.** Generated at backend start, written only to `.studio-lab-local/identities.json` (gitignored), never printed. The
  form's password field is masked and uncontrolled: read once on submit, emptied in the same step, never in state, props, HTML,
  logs, the session store or an error. No H9b credential or address is anywhere in source.
- **Backend.** Binds 127.0.0.1 only; answers a browser page only from localhost or 127.0.0.1; invites no cookies; records method and path only.
- **Production.** The branch is inside the page's `NODE_ENV` block with the rest of the lab; `check-production-build.mjs` now also
  scans for the lab's password field, refusal sentence, session key, settings folder and sign-in markup. (It does not scan for
  `signInWithPassword`: the Supabase library the app ships has a method of that name.)

## Tests

`config.test.ts` (11): the refusal matrix. `lab-client.test.ts` (11): the address guard, wrong passwords, no logging, **the decoy
test** (with `NEXT_PUBLIC_SUPABASE_URL` pointing at a hosted-looking address, every request of a real sign-in, read and save goes
to the lab's address and none to the decoy), the guarded fetch, and the source boundaries. `local-lab.test.tsx` (7): the signed-out
page, refused sign-ins, sign in as A, edit, save and a reload that restores it, the Sideline cover round trip, conflict choices
against the real revision check, a session ended on the server, sign-out and then B with nothing of A anywhere.
`local-backend.test.mjs` (7). Breaking each safeguard on purpose (the three explicit request configurations, the guard, the
address check) is caught by the tests; the library's own use of the guarded fetch is defence in depth and changes no behavior.

## Not here

Hosted mode, the real H9b accounts, draft creation, the adult attestation, photos, publishing, sign-up, password reset.
