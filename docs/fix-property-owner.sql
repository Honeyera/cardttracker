-- =====================================================================
-- Align the owner (user_id) across the property tables.
--
-- Why: every seed script picked the owner with
--     (select user_id from public.accounts limit 1)
-- and LIMIT 1 without ORDER BY is non-deterministic in Postgres. If any run
-- grabbed a different user_id, RLS ("using (auth.uid() = user_id)") hides
-- those rows from the app — silently, with no error. Empty rules look exactly
-- like "nothing is tagged": rent roll $0, property cards $0 in and $0 out.
--
-- The properties themselves DO render in the app, which proves
-- properties.user_id is the logged-in owner. So use that as the source of
-- truth rather than guessing again.
--
-- Idempotent, and a harmless no-op if the ids already match.
-- =====================================================================

with owner as (
  select user_id from public.properties order by created_at limit 1
)
select 'owner (from properties)' as label, user_id::text as value from owner
union all
select 'accounts',             user_id::text || '  x' || count(*) from public.accounts             group by user_id
union all
select 'properties',           user_id::text || '  x' || count(*) from public.properties           group by user_id
union all
select 'property_rules',       user_id::text || '  x' || count(*) from public.property_rules       group by user_id
union all
select 'property_tenants',     user_id::text || '  x' || count(*) from public.property_tenants     group by user_id
union all
select 'transaction_property', user_id::text || '  x' || count(*) from public.transaction_property group by user_id;

-- ---- The fix -------------------------------------------------------------
update public.property_rules       set user_id = (select user_id from public.properties order by created_at limit 1)
  where user_id is distinct from (select user_id from public.properties order by created_at limit 1);
update public.property_tenants     set user_id = (select user_id from public.properties order by created_at limit 1)
  where user_id is distinct from (select user_id from public.properties order by created_at limit 1);
update public.transaction_property set user_id = (select user_id from public.properties order by created_at limit 1)
  where user_id is distinct from (select user_id from public.properties order by created_at limit 1);

-- Properties too, in case the 4 rows disagree with each other.
update public.properties set user_id = (select user_id from public.properties order by created_at limit 1)
  where user_id is distinct from (select user_id from public.properties order by created_at limit 1);

-- ---- Check: should be ONE user_id and 49 rules --------------------------
select user_id, count(*) as rules from public.property_rules group by user_id;
