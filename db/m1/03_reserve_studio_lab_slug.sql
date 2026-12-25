-- M1, forward-only correction to slice 1: "studio-lab" is a reserved username.
--
-- NOT A MIGRATION YET. Like the other files in db/m1/, nothing reads this except the tests, until the founders approve the
-- finished M1 and these files become one migration. See db/m1/README.md.
--
-- Why: /studio-lab is a development-only route in the application. A production server answers it with 404, so an athlete who
-- held that username would have a page nobody could open. The application reserved the name in RESERVED_SLUGS
-- (src/lib/athlete-profile.ts), and the database must refuse the same names or the two disagree (scripts/m1-draft-fields-suite.mjs
-- compares them).
--
-- Forward-only: 01_draft_field_validation.sql and 02_private_drafts.sql are frozen (scripts/hosted-tests/b2-p4a/sql-freeze.manifest.json)
-- and are NOT edited. This file replaces one function, and only that function: the same signature, the same body shape, every
-- earlier name kept, one name added. Nothing is dropped, no table or policy is touched, no data is read or written.
-- Must run after 01_draft_field_validation.sql (the function and the private schema exist).

create or replace function private.draft_reserved_slugs()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'get-started', 'edit-profile', 'athletes', 'jordan-bell', 'example', 'api',
    'admin', 'login', 'signup', 'onboarding',
    'studio-lab',
    'guardian',
    'privacy', 'terms',
    'about', 'contact', 'support', 'help', 'pricing', 'blog', 'resources',
    'account', 'settings', 'dashboard',
    'recruiting', 'nil',
    'www', 'app'
  ]::text[]
$$;

-- CREATE OR REPLACE keeps the function's privileges; they are stated again so this file is correct on its own. No client
-- role may call it.
revoke all on function private.draft_reserved_slugs() from public, anon, authenticated, service_role;
