-- H0/H1 throwaway setup. NOT A MIGRATION. Never run on production, Ops or Runtime
-- Acceptance. Run as one transaction, after 00-preflight.sql passes.
-- See docs/proposals/h0-h1-test-plan.md.
--
-- A small model of M1's publisher: one table stands in for published_media and the
-- live rows. H0 and H1 are run again on the real M1 SQL when it exists.
begin;

-- ── The publisher role ────────────────────────────────────────────────────────

create role h0_publisher nologin noinherit nobypassrls nocreatedb nocreaterole;
-- Lets the APIs switch to this role for a token that names it. Revoking it is the
-- emergency stop, which test H0-12 measures.
grant h0_publisher to authenticator with inherit false, set true;

-- ── The model ─────────────────────────────────────────────────────────────────

create schema h0h1;
revoke all on schema h0h1 from public;

create table h0h1.copies (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  path text not null unique,
  state text not null check (state in ('pending', 'live', 'retired', 'abandoned')),
  -- Whether a published page names this copy.
  published boolean not null default false,
  owner_eligible boolean not null default true,
  expires_at timestamptz not null
);
alter table h0h1.copies enable row level security;
revoke all on table h0h1.copies from public, anon, authenticated, service_role, h0_publisher;

-- Something the publisher must not reach, with the access a signed-in user has.
-- GraphQL shows only tables that have a primary key.
create table public.h0_canary (note text primary key);
insert into public.h0_canary values ('canary');
alter table public.h0_canary enable row level security;
revoke all on table public.h0_canary from public, anon, authenticated, service_role;
grant select on table public.h0_canary to authenticated;
create policy "h0 canary" on public.h0_canary for select to authenticated using (true);

-- ── What the policies ask ─────────────────────────────────────────────────────

create function h0h1.may_insert(p_name text) returns boolean
language sql security definer volatile set search_path = ''
as $$
  select exists (
    select 1 from h0h1.copies c
    where c.path = p_name and c.state = 'pending' and not c.published
      and c.owner_eligible and c.expires_at > clock_timestamp()
  )
$$;

create function h0h1.may_delete(p_name text) returns boolean
language sql security definer volatile set search_path = ''
as $$
  select exists (
    select 1 from h0h1.copies c
    where c.path = p_name and c.state in ('retired', 'abandoned') and not c.published
  )
$$;

create function h0h1.is_published(p_name text) returns boolean
language sql security definer stable set search_path = ''
as $$
  select exists (
    select 1 from h0h1.copies c
    where c.path = p_name and c.state = 'live' and c.published
      and split_part(p_name, '/', 1) = c.owner_id::text
      and split_part(p_name, '/', 2) = 'hero'
  )
$$;

-- Stands in for commit_publication. Also shows that a definer function can see whether
-- the object exists.
create function public.h0_commit(p_id uuid) returns text
language plpgsql security definer set search_path = ''
as $$
begin
  update h0h1.copies c set state = 'live', published = true
  where c.id = p_id and c.state = 'pending' and c.owner_eligible
    and c.expires_at > clock_timestamp()
    and exists (
      select 1 from storage.objects o where o.bucket_id = 'h1-published' and o.name = c.path
    );
  return case when found then 'live' else 'refused' end;
end;
$$;

revoke all on function
  h0h1.may_insert(text), h0h1.may_delete(text), h0h1.is_published(text), public.h0_commit(uuid)
from public, anon, authenticated, service_role;

-- ── Grants: everything the publisher has ──────────────────────────────────────

grant usage on schema public, storage, h0h1 to h0_publisher;
grant select, insert, delete on table storage.objects to h0_publisher;
grant execute on function h0h1.may_insert(text), h0h1.may_delete(text), public.h0_commit(uuid)
  to h0_publisher;

-- A policy runs its function as the caller, so readers need these two.
grant usage on schema h0h1 to anon, authenticated;
grant execute on function h0h1.is_published(text) to anon, authenticated;

-- ── Buckets ───────────────────────────────────────────────────────────────────

-- h1-control proves that a refused request was refused by a policy and not by a
-- mistake in the test: the same request must succeed there. h1-empty stays empty:
-- Storage answers "not empty" before it looks at permission, so only an empty bucket can
-- show that the publisher may not delete one.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('h1-published', 'h1-published', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']),
  ('h1-control', 'h1-control', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']),
  ('h1-empty', 'h1-empty', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']);

-- ── Policies ──────────────────────────────────────────────────────────────────

-- Plain uploads only. Naming the operation is what refuses signed upload URLs, copies
-- and resumable uploads, which need the same INSERT privilege.
create policy "h0 publisher inserts a pending copy"
on storage.objects for insert to h0_publisher
with check (
  bucket_id = 'h1-published'
  and (storage.allow_only_operation('object.upload'))
  and h0h1.may_insert(name)
);

-- Storage needs SELECT to delete. It is allowed for that operation only, so the
-- publisher can neither read nor sign.
create policy "h0 publisher finds a dead copy to delete"
on storage.objects for select to h0_publisher
using (
  bucket_id = 'h1-published'
  and (storage.allow_only_operation('object.delete_many'))
  and h0h1.may_delete(name)
);

create policy "h0 publisher deletes a dead copy"
on storage.objects for delete to h0_publisher
using (
  bucket_id = 'h1-published'
  and (storage.allow_only_operation('object.delete_many'))
  and h0h1.may_delete(name)
);

-- One exactly named published photo: make a signed link to it, and nothing else. Not
-- downloading: hosted Storage gives a download the same operation name as reading a
-- file's details, and not the name it documents.
create policy "h1 anyone signs a published photo by name"
on storage.objects for select to anon, authenticated
using (
  bucket_id = 'h1-published'
  and (storage.allow_only_operation('object.sign'))
  and h0h1.is_published(name)
);

-- The control bucket is open to signed-in users for every operation.
create policy "h1 control"
on storage.objects for all to authenticated
using (bucket_id = 'h1-control') with check (bucket_id = 'h1-control');

commit;
