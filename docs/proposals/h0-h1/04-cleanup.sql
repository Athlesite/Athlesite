-- Cleanup, if the project is kept for later tests. Deleting the project is simpler.
-- First empty and delete the h1 buckets in the dashboard: deleting rows with SQL would
-- leave the files behind.
begin;
do $$
begin
  if to_regnamespace('h0h1') is null
     or exists (select 1 from auth.users)
     or to_regclass('supabase_migrations.schema_migrations') is not null then
    raise exception 'this is not the H0/H1 test project';
  end if;
  if exists (select 1 from storage.buckets where id in ('h1-published', 'h1-control', 'h1-empty')) then
    raise exception 'empty and delete the h1 buckets first';
  end if;
end;
$$;
drop policy "h0 publisher inserts a pending copy" on storage.objects;
drop policy "h0 publisher finds a dead copy to delete" on storage.objects;
drop policy "h0 publisher deletes a dead copy" on storage.objects;
-- The second name is from the first version of the setup. The last query below fails if
-- any policy of either version is left.
drop policy if exists "h1 anyone signs a published photo by name" on storage.objects;
drop policy if exists "h1 anyone reads a published photo by name" on storage.objects;
drop policy "h1 control" on storage.objects;
drop function public.h0_commit(uuid);
drop table public.h0_canary;
drop schema h0h1 cascade;
revoke all on table storage.objects from h0_publisher;
revoke all on schema public, storage from h0_publisher;
drop role h0_publisher;
commit;
-- Nothing may remain:
select count(*) = 0 as clean from (
  select 1 from pg_roles where rolname = 'h0_publisher'
  union all select 1 from pg_namespace where nspname = 'h0h1'
  union all select 1 from pg_policy where polname like 'h0 %' or polname like 'h1 %'
) as remaining;
