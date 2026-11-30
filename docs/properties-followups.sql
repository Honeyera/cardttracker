-- =====================================================================
-- Properties follow-ups. Run in the PERSONAL project. Idempotent.
--   1. Enables auto-amortizing loan balances (no Plaid connection needed)
--   2. Aligns 706's expected rent with what's actually received
--   3. (reference) Finds historical mortgage payees to tag
--   4. (optional) Seeds the known tenant
-- =====================================================================

-- ---- 1. Auto-amortizing balances ------------------------------------
-- Records WHEN each balance was accurate. The app then replays the principal
-- portion of every mortgage payment after that date, so equity stays correct
-- on its own. Without the date the app leaves the balance untouched (it won't
-- guess), which is why this column matters.
alter table public.properties add column if not exists mortgage_balance_date date;

update public.properties set mortgage_balance_date = date '2026-11-30'
where mortgage_balance_date is null
  and name in ('701 Zlotkin Cir', '705 Zlotkin Cir', '706 Zlotkin Cir', '410 Brookview Ct');

-- ---- 2. 706's expected rent -----------------------------------------
-- Receipts are consistently $929.20 (NJ assistance) + $935.00 (tenant Zelle)
-- = $1,864.20/mo, vs the $1,764 on record. Aligning it makes the rent roll read
-- "Paid" instead of flagging a surplus every month.
-- (Skip or revert this if $1,764 really is the lease amount.)
update public.properties set target_rent = 1864.20
where name = '706 Zlotkin Cir' and target_rent = 1764.00;

-- ---- 3. Historical mortgage servicers (reference) --------------------
-- The loans were with other servicers before VALON; those payments are
-- unassigned. Find them, then send the payee names + amounts so they can be
-- mapped (their amounts differ per property, same as VALON):
--
--   select date_trunc('month', transaction_date) as month,
--          description, count(*), min(amount), max(amount)
--   from public.transactions
--   where account_id in (select id from public.accounts where last_four = '5097')
--     and amount between 900 and 1600
--     and transaction_date < date '2026-01-01'
--   group by 1, 2
--   order by 1 desc, 2;

-- ---- 4. Known tenant (optional) --------------------------------------
-- 706's rent arrives as NJ rental assistance + a monthly Zelle from Kamila
-- Kafizova, which reads as a rental-assistance tenancy. Uncomment to record
-- her as the tenant (add lease dates in the app afterwards):
--
-- insert into public.property_tenants (user_id, property_id, name, monthly_rent, is_active)
-- select o.user_id, p.id, 'Kamila Kafizova', 1864.20, true
-- from (select user_id from public.accounts limit 1) o
-- join public.properties p on p.name = '706 Zlotkin Cir'
-- where not exists (select 1 from public.property_tenants t
--                   where t.property_id = p.id and t.name = 'Kamila Kafizova');

-- ---- Check ------------------------------------------------------------
-- select name, target_rent, mortgage_balance, mortgage_balance_date
-- from public.properties order by sort_order;
