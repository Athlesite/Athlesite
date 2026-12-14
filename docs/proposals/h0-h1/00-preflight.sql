-- H0/H1 preflight. READ ONLY. Run first; stop unless every row says ok = true.
-- Disposable test project only. See docs/proposals/h0-h1-test-plan.md.
select * from (values
  ('PostgreSQL 17',
   current_setting('server_version_num')::int / 10000 = 17),
  ('no accounts', not exists (select 1 from auth.users)),
  ('no buckets and no objects',
   not exists (select 1 from storage.buckets) and not exists (select 1 from storage.objects)),
  ('no tables in public',
   not exists (select 1 from pg_class
     where relnamespace = 'public'::regnamespace and relkind in ('r', 'p', 'v', 'm', 'f'))),
  ('no migration history', to_regclass('supabase_migrations.schema_migrations') is null),
  ('no policy on storage.objects yet',
   not exists (select 1 from pg_policy where polrelid = 'storage.objects'::regclass)),
  ('row-level security is on for storage.objects',
   (select relrowsecurity from pg_class where oid = 'storage.objects'::regclass)),
  ('operation helpers exist',
   to_regprocedure('storage.allow_only_operation(text)') is not null
   and to_regprocedure('storage.allow_any_operation(text[])') is not null),
  -- If false, stop. Supabase's documented alternative makes the publisher a member of
  -- anon, and it would then pass every policy written for anon.
  ('this role may pass on the Storage privileges the publisher needs',
   has_schema_privilege(current_user, 'storage', 'usage with grant option')
   and has_table_privilege(current_user, 'storage.objects', 'select with grant option')
   and has_table_privilege(current_user, 'storage.objects', 'insert with grant option')
   and has_table_privilege(current_user, 'storage.objects', 'delete with grant option'))
) as checks(name, ok);
