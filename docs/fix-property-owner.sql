-- =====================================================================
-- Repair app access to the property tables.
--
-- Symptom: rent roll $0 / Late and property cards $0 in / $0 out, even though
-- the rules and transactions are all present when queried in the SQL editor.
-- The SQL editor runs as postgres and BYPASSES RLS, so "the rows are there"
-- proves nothing about what the logged-in app can see.
--
-- Two causes produce that exact symptom, both silent (no error, just 0 rows):
--   A. RLS is enabled on the table but no SELECT policy exists.
--   B. The rows carry a different user_id than the logged-in owner, so
--      "using (auth.uid() = user_id)" filters them all out.
--
-- Tell-tale: properties + property_tenants render but property_rules does not.
-- They are created in that order by setup-properties.sql, so a loop that died
-- partway leaves exactly the first two with policies.
--
-- Idempotent. Safe to re-run.
-- =====================================================================

-- ---- 1. BEFORE: what does the app actually have access to? --------------
select tablename, policyname, cmd, qual::text as using_expr
from pg_policies
where schemaname = 'public'
  and tablename in ('properties','property_tenants','property_rules','transaction_property')
order by tablename;

select 'properties'           as tbl, user_id::text, count(*) from public.properties           group by 1,2
union all
select 'property_tenants',          user_id::text, count(*) from public.property_tenants     group by 1,2
union all
select 'property_rules',            user_id::text, count(*) from public.property_rules       group by 1,2
union all
select 'transaction_property',      user_id::text, count(*) from public.transaction_property group by 1,2;

-- ---- 2. Cause A: (re)create the per-table owner policy ------------------
do $$
declare t text;
begin
  foreach t in array array['properties','property_tenants','property_rules','transaction_property']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', 'own ' || t, t);
    execute format(
      'create policy %I on public.%I for all to authenticated '
      'using (auth.uid() = user_id) with check (auth.uid() = user_id)',
      'own ' || t, t);
  end loop;
end $$;

-- ---- 3. Cause B: align user_id onto the known-good owner ----------------
-- The 4 properties DO render in the app, which proves properties.user_id is
-- the logged-in owner. Use that as the source of truth rather than
-- "(select user_id from accounts limit 1)" — LIMIT 1 without ORDER BY is
-- non-deterministic in Postgres, which is how the ids could drift apart.
update public.property_rules       set user_id = (select user_id from public.properties order by created_at limit 1)
  where user_id is distinct from (select user_id from public.properties order by created_at limit 1);
update public.property_tenants     set user_id = (select user_id from public.properties order by created_at limit 1)
  where user_id is distinct from (select user_id from public.properties order by created_at limit 1);
update public.transaction_property set user_id = (select user_id from public.properties order by created_at limit 1)
  where user_id is distinct from (select user_id from public.properties order by created_at limit 1);

-- ---- 4. AFTER: expect 4 policies and ONE user_id with 49 rules ----------
select tablename, policyname from pg_policies
where schemaname = 'public'
  and tablename in ('properties','property_tenants','property_rules','transaction_property')
order by tablename;

select user_id::text, count(*) as rules from public.property_rules group by 1;
