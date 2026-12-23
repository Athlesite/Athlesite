-- READ ONLY. CANDIDATE, FOR REVIEW ONLY. NOT RUN ON ANY HOSTED PROJECT.
--
-- What the permission audit of db/m1/04 will say about the roles of a hosted project, before 04 is
-- tried there. It needs nothing of M1, creates nothing, and ends in ROLLBACK.
--
-- WHERE: only the disposable Supabase project, in its SQL editor, by a founder, after both founders
-- have allowed it. Never production, Ops or Runtime Acceptance: check the project's name above the
-- editor first, and write its name and the time beside the answer. The answer holds role names and
-- no athlete's data. Do not put the project's reference in this repository.
--
-- WHO: as the role that will apply M1, normally postgres. The first row says who asked.
--
-- STOP unless every row says ok. What to do about each: db/m1/README.md, "Check first on a hosted
-- project". An ok here does not accept anything. 04 asks for itself when it is applied, and also
-- looks at grants on its own tables and functions, which do not exist yet.

begin transaction read only;

with
  me as (select oid, rolname::text as name from pg_catalog.pg_roles where rolname = current_user),
  roles as (
    select r.oid, r.rolname::text as name, r.rolsuper, r.rolbypassrls,
      pg_catalog.pg_has_role(r.oid, 'authenticated', 'member') as as_athlete,
      pg_catalog.pg_has_role(r.oid, 'pg_write_all_data', 'member') as writes_all,
      pg_catalog.pg_has_role(r.oid, (select oid from me), 'member') as as_owner
    from pg_catalog.pg_roles r
  ),
  memberships as (
    select r.name as member, o.name as belongs_to, o.as_athlete, m.admin_option, m.inherit_option, m.set_option
    from pg_catalog.pg_auth_members m
    join roles r on r.oid = m.member
    join roles o on o.oid = m.roleid
  ),
  -- Every membership of the roles that matter, in words, for the founders to read.
  told as (
    select member, string_agg(
      belongs_to || ' (admin ' || admin_option || ', inherit ' || inherit_option || ', set ' || set_option || ')',
      ', ' order by belongs_to, admin_option) as list
    from memberships group by member
  ),
  checks (place, name, ok, found) as (
    select 1, 'asked by the role that will own M1, which is not a superuser',
      not r.rolsuper and r.name not in ('anon', 'authenticated', 'service_role', 'authenticator'), r.name
    from roles r join me on me.oid = r.oid
    union all
    select 2, 'PostgreSQL 17', current_setting('server_version_num')::int / 10000 = 17, current_setting('server_version')
    union all
    select 3, 'M1 is not installed yet', to_regprocedure('private.unexpected_writers()') is null, null
    union all
    select 4, 'the API login exists and can act as an athlete',
      coalesce(bool_or(r.as_athlete), false), max(t.list)
    from roles r left join told t on t.member = r.name where r.name = 'authenticator'
    union all
    select 5, 'nobody else can act as an athlete, but the owner and the Storage login',
      count(*) = 0, string_agg(r.name || ' <- ' || coalesce(t.list, ''), ' | ' order by r.name)
    from roles r left join told t on t.member = r.name
    where r.as_athlete and not r.rolsuper and r.oid <> (select oid from me)
      and r.name not in ('authenticated', 'authenticator', 'supabase_storage_admin')
    union all
    select 6, 'the Storage login can only through authenticator, and cannot hand that on',
      count(*) filter (where m.as_athlete and (m.belongs_to <> 'authenticator' or m.admin_option)) = 0,
      string_agg(m.belongs_to || ' (admin ' || m.admin_option || ', inherit ' || m.inherit_option || ', set ' || m.set_option || ')',
        ', ' order by m.belongs_to, m.admin_option)
    from memberships m where m.member = 'supabase_storage_admin'
    union all
    select 7, 'nobody but a superuser can become the owner',
      count(*) = 0, string_agg(r.name || ' <- ' || coalesce(t.list, ''), ' | ' order by r.name)
    from roles r left join told t on t.member = r.name
    where r.as_owner and r.oid <> (select oid from me)
      and (not r.rolsuper or r.name in ('anon', 'authenticated', 'service_role', 'authenticator'))
    union all
    select 8, 'the Supabase CLI has left no login of its own (cli_login_...)',
      count(*) = 0, string_agg(r.name || ' <- ' || coalesce(t.list, ''), ' | ' order by r.name)
    from roles r left join told t on t.member = r.name where r.name like 'cli\_login\_%'
    union all
    select 9, 'nobody but the owner may write everything',
      count(*) = 0, string_agg(r.name, ', ' order by r.name)
    from roles r where r.writes_all and not r.rolsuper and r.name <> 'pg_write_all_data' and r.oid <> (select oid from me)
    union all
    select 10, 'row-level security holds for athletes, visitors and both logins',
      count(*) = 0, string_agg(r.name, ', ' order by r.name)
    from roles r where r.rolbypassrls and r.name in ('anon', 'authenticated', 'authenticator', 'supabase_storage_admin')
    union all
    select 11, 'athletes and visitors belong to no other role',
      count(*) = 0, string_agg(m.member || ' <- ' || m.belongs_to, ', ' order by m.member, m.belongs_to)
    from memberships m where m.member in ('anon', 'authenticated')
    union all
    select 12, 'the owner may add a trigger to auth.users',
      has_table_privilege('auth.users', 'trigger'), null
  )
select name as "check", ok, found from checks order by place;

rollback;
