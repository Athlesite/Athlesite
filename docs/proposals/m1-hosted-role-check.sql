-- READ ONLY. CANDIDATE, FOR REVIEW ONLY. NOT RUN ON ANY HOSTED PROJECT.
--
-- What the permission audit of db/m1/04 will say about the roles of a hosted project, and about the
-- tables and functions that are already there, before 04 is tried. It needs nothing of M1, creates
-- nothing, and ends in ROLLBACK.
--
-- WHERE: only the disposable Supabase project, in its SQL editor, by a founder, after both founders
-- have allowed it. Never production, Ops or Runtime Acceptance: check the project's name above the
-- editor first, and write its name and the time beside the answer. The answer holds names of roles,
-- tables and functions, and no athlete's data. Do not put the project's reference in this repository.
--
-- WHO: as the role that will apply M1, normally postgres. The first row says who asked.
--
-- STOP unless every row says ok. What to do about each: db/m1/README.md, "Check first on a hosted
-- project". An ok here does not accept anything, and 04 asks for itself when it is applied. 02 and 04
-- first take the known rights of PUBLIC, anon, authenticated and service_role away, on the three tables
-- and the exact functions named below, so those are not counted here. Nothing takes away what is granted
-- in the schema private, so there every right counts, also to read: stricter than 04. It cannot see what somebody grants later, or a grant that M1 fails to take away for a
-- reason nobody thought of. 04 would.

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
  -- The three tables of today that 04 guards. Its audit counts these six rights, on a table or a column.
  -- And every table that is in the schema private already.
  tables as (
    select c.oid, c.relowner, c.relacl, c.relrowsecurity,
      case when c.relnamespace = to_regnamespace('private') then 'private' else 'table' end as kind,
      case when c.relnamespace = to_regnamespace('private') then 'private.' else '' end || c.relname::text as name
    from pg_catalog.pg_class c
    where c.relnamespace = to_regnamespace('private') and c.relkind in ('r', 'p')
      or c.oid in (to_regclass('public.athlete_profiles'), to_regclass('public.athlete_participation'),
      to_regclass('public.participation_events'))
  ),
  granted as (
    select t.kind, t.name, t.relowner as owner, g.grantor, g.grantee, g.privilege_type
    from tables t cross join lateral pg_catalog.aclexplode(t.relacl) g
    union
    select t.kind, t.name || '.' || a.attname, t.relowner, g.grantor, g.grantee, g.privilege_type
    from tables t
    join pg_catalog.pg_attribute a on a.attrelid = t.oid and not a.attisdropped
    cross join lateral pg_catalog.aclexplode(a.attacl) g
  ),
  -- The functions whose callers 04 lists, exactly as M1 makes them: only on these does it take grants
  -- away. The first two are there today, and it replaces them in place, which keeps their grants. 04
  -- goes by the name, so another function with one of these names counts, whatever its arguments.
  contract (name, arguments) as (
    values
      ('initialize_adult_participation', '(text,text,text)'),
      ('record_acceptance_bundle', '(text,text,text)'),
      ('create_profile_draft', '(jsonb)'),
      ('save_profile_draft', '(uuid,integer,jsonb)'),
      ('begin_publication', '(uuid,integer,uuid,integer,text)'),
      ('commit_publication', '(uuid,uuid)'),
      ('own_deletion_is_open', '()')
  ),
  -- Those, and every function that is in the schema private already.
  functions as (
    select p.oid::regprocedure::text as name, p.proowner as owner, p.proacl,
      case when p.pronamespace = to_regnamespace('private') then 'private' else 'function' end as kind,
      coalesce(p.oid = to_regprocedure('public.' || c.name || c.arguments), false) as revoked_by_m1
    from pg_catalog.pg_proc p
    left join contract c on p.pronamespace = 'public'::regnamespace and c.name = p.proname
    where p.pronamespace = to_regnamespace('private') or c.name is not null
  ),
  runnable as (
    select f.kind, f.name, f.owner, g.grantor, g.grantee, g.privilege_type, f.revoked_by_m1
    from functions f
    -- No list of grants means PostgreSQL's default, which lets everyone run it.
    cross join lateral pg_catalog.aclexplode(coalesce(f.proacl, pg_catalog.acldefault('f', f.owner))) g
  ),
  -- What the owner's new tables and functions are born with.
  born as (
    select case d.defaclobjtype when 'r' then 'new tables' else 'new functions' end as name,
      d.defaclrole as owner, d.defaclrole as grantor, g.grantee, g.privilege_type
    from pg_catalog.pg_default_acl d cross join lateral pg_catalog.aclexplode(d.defaclacl) g
    where d.defaclrole = (select oid from me) and d.defaclobjtype in ('r', 'f')
      and d.defaclnamespace in (0, 'public'::regnamespace, coalesce(to_regnamespace('private'), 0::oid))
  ),
  -- Of all those, what M1 does not take away: it does so for these four, only what the owner granted,
  -- and never in the schema private.
  left_over as (
    select x.kind, coalesce(r.rolname::text, 'PUBLIC') || ':' || x.privilege_type || ':' || x.name as writer
    from (
      select g.*, g.kind = 'table' as revoked_by_m1 from granted g union all
      select * from runnable union all
      select 'born', b.*, true from born b
    ) x
    left join pg_catalog.pg_roles r on r.oid = x.grantee
    where x.grantee <> x.owner
      and (x.kind = 'private'
        or x.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'EXECUTE'))
      and not (x.revoked_by_m1 and x.grantor = x.owner
        and (x.grantee = 0 or r.rolname in ('anon', 'authenticated', 'service_role')))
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
    from roles r left join told t on t.member = r.name where r.name ~ '^cli_login_'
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
    union all
    select 13, 'the three tables belong to the owner, and nobody unexpected may write them',
      (select count(*) = 3 and bool_and(t.relowner = (select oid from me)) from tables t where t.kind = 'table')
        and (select count(*) = 0 from left_over l where l.kind = 'table'),
      concat_ws(' | ',
        (select string_agg(t.name || ' belongs to ' || pg_catalog.pg_get_userbyid(t.relowner), ', ' order by t.name)
          from tables t where t.kind = 'table' and t.relowner <> (select oid from me)),
        (select string_agg(l.writer, ', ' order by l.writer) from left_over l where l.kind = 'table'))
    union all
    select 14, 'row-level security is on for the three tables',
      count(*) = 0, string_agg(t.name, ', ' order by t.name)
    from tables t where t.kind = 'table' and not t.relrowsecurity
    union all
    select 15, 'functions with a name M1 uses are the owner''s, and nobody unexpected may run one',
      count(*) = 0, string_agg(u.what, ', ' order by u.what)
    from (
      select l.writer as what from left_over l where l.kind = 'function'
      union all
      select f.name || ' belongs to ' || pg_catalog.pg_get_userbyid(f.owner)
      from functions f where f.kind = 'function' and f.owner <> (select oid from me)
    ) u
    union all
    select 16, 'what the owner creates is not granted to anybody unexpected',
      count(*) = 0, string_agg(l.writer, ', ' order by l.writer)
    from left_over l where l.kind = 'born'
    union all
    select 17, 'what is in the schema private is the owner''s, and nobody else has a right to it',
      count(*) = 0, string_agg(u.what, ', ' order by u.what)
    from (
      select l.writer as what from left_over l where l.kind = 'private'
      union all
      select t.name || ' belongs to ' || pg_catalog.pg_get_userbyid(t.relowner)
      from tables t where t.kind = 'private' and t.relowner <> (select oid from me)
      union all
      select f.name || ' belongs to ' || pg_catalog.pg_get_userbyid(f.owner)
      from functions f where f.kind = 'private' and f.owner <> (select oid from me)
    ) u
  )
select name as "check", ok, found from checks order by place;

rollback;
