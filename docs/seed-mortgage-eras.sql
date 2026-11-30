-- =====================================================================
-- Exact mortgage rules per escrow era. Run AFTER import-td-history.sql.
-- Idempotent. Supersedes docs/seed-historical-mortgage-rules.sql.
--
-- Confirmed mapping (servicer portal, July 2026 + current):
--   701 Zlotkin   loan 5868892741
--   706 Zlotkin   loan 2779623784
--   705 Zlotkin   loan 2863170671
--   410 Brookview loan 3102987166
--
-- Escrow eras seen in the TD data (all four post the same day each month):
--   Era 1  Jan–Aug 2025   Mr. Cooper   1171.67 / 1180.84 / 1184.77 / 1215.92  <- mapping UNKNOWN
--   Era 2  Sep 2025       Mr. Cooper   1121.96 / 1158.06 / 1212.52 / 1224.67
--   Era 3  Oct 2025–Apr26 Mr. Cooper   1122.11 / 1158.20 / 1208.79 / 1232.23
--   Era 3b May–Aug 2026   VALON        (same four amounts)
--   Era 4  Sep 2026–now   VALON        1220.80 / 1253.07 / 1273.26 / 1254.34
--
-- NOTE the ordering is NOT stable across eras: 705 and 410 swap between era 3
-- and era 4. That's why each era needs its own amounts rather than a rank rule.
-- =====================================================================

-- ---- 1. Allow several AMOUNTS per (payee, property) ------------------
-- Previously one row per (payee, property); each era needs its own amount.
alter table public.property_rules add column if not exists id uuid default gen_random_uuid();
update public.property_rules set id = gen_random_uuid() where id is null;
alter table public.property_rules drop constraint if exists property_rules_pkey;
alter table public.property_rules add primary key (id);
create unique index if not exists property_rules_uniq
  on public.property_rules (user_id, merchant_key, property_id, coalesce(amount, -1));

-- ---- 2. Drop the placeholder Cooper rules ---------------------------
-- They had NULL amounts (spread one-per-property). Replaced below by exact ones.
delete from public.property_rules where merchant_key = 'cooper' and amount is null;

-- ---- 3. Exact rules: eras 2, 3, 3b, 4 -------------------------------
insert into public.property_rules (user_id, merchant_key, property_id, category, amount)
select o.user_id, v.merchant_key, p.id, 'mortgage', v.amount
from (select user_id from public.accounts limit 1) o
cross join (values
  -- Era 2 (Sep 2025, Mr. Cooper)
  ('cooper', '701 Zlotkin Cir',  1121.96),
  ('cooper', '706 Zlotkin Cir',  1158.06),
  ('cooper', '705 Zlotkin Cir',  1212.52),
  ('cooper', '410 Brookview Ct', 1224.67),
  -- Era 3 (Oct 2025 - Apr 2026, Mr. Cooper)
  ('cooper', '701 Zlotkin Cir',  1122.11),
  ('cooper', '706 Zlotkin Cir',  1158.20),
  ('cooper', '705 Zlotkin Cir',  1208.79),
  ('cooper', '410 Brookview Ct', 1232.23),
  -- Era 3b (May - Aug 2026, VALON, same amounts)
  ('valon',  '701 Zlotkin Cir',  1122.11),
  ('valon',  '706 Zlotkin Cir',  1158.20),
  ('valon',  '705 Zlotkin Cir',  1208.79),
  ('valon',  '410 Brookview Ct', 1232.23)
) as v(merchant_key, prop_name, amount)
join public.properties p on p.name = v.prop_name
where not exists (
  select 1 from public.property_rules r
  where r.merchant_key = v.merchant_key and r.property_id = p.id and r.amount = v.amount
);

-- ---- 4. Era 1 (Jan-Aug 2025): mapping unknown -> spread -------------
-- Each era-1 amount is registered against ALL FOUR properties, so the app sees
-- a tie and spreads the four same-day payments one per property. Portfolio
-- totals are exact; the per-property split is approximate (the four amounts are
-- only ~$44 apart, so the error is small). Replace with exact rules once the
-- servicer's Jan-Aug 2025 payment per loan is known.
insert into public.property_rules (user_id, merchant_key, property_id, category, amount)
select o.user_id, 'cooper', p.id, 'mortgage', v.amount
from (select user_id from public.accounts limit 1) o
cross join (values (1171.67), (1180.84), (1184.77), (1215.92)) as v(amount)
join public.properties p
  on p.name in ('701 Zlotkin Cir', '705 Zlotkin Cir', '706 Zlotkin Cir', '410 Brookview Ct')
where not exists (
  select 1 from public.property_rules r
  where r.merchant_key = 'cooper' and r.property_id = p.id and r.amount = v.amount
);

-- ---- 5. Future-proofing: the loans moved to Lakeview/Carrington -----
-- The servicer portal now shows "Lakeview, subserviced by Carrington", so the
-- bank description may change from VALON. Register the current amounts against
-- those names too, so a rename doesn't silently orphan your mortgage payments.
insert into public.property_rules (user_id, merchant_key, property_id, category, amount)
select o.user_id, v.merchant_key, p.id, 'mortgage', v.amount
from (select user_id from public.accounts limit 1) o
cross join (values
  ('carrington', '701 Zlotkin Cir',  1220.80),
  ('carrington', '706 Zlotkin Cir',  1253.07),
  ('carrington', '705 Zlotkin Cir',  1273.26),
  ('carrington', '410 Brookview Ct', 1254.34),
  ('lakeview',   '701 Zlotkin Cir',  1220.80),
  ('lakeview',   '706 Zlotkin Cir',  1253.07),
  ('lakeview',   '705 Zlotkin Cir',  1273.26),
  ('lakeview',   '410 Brookview Ct', 1254.34)
) as v(merchant_key, prop_name, amount)
join public.properties p on p.name = v.prop_name
where not exists (
  select 1 from public.property_rules r
  where r.merchant_key = v.merchant_key and r.property_id = p.id and r.amount = v.amount
);

-- ---- Check ------------------------------------------------------------
-- select r.merchant_key, p.name, r.amount
-- from public.property_rules r join public.properties p on p.id = r.property_id
-- where r.category = 'mortgage' order by r.merchant_key, r.amount, p.name;
