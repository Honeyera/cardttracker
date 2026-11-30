-- =====================================================================
-- Payee → property rules, including SHARED payees split by amount.
-- Run AFTER setup-properties.sql and seed-properties.sql.
-- Idempotent.
--
-- merchant_key is now a lowercase SUBSTRING matched against the payee and the
-- raw description, so "valon" catches "VALON PAYMENT", "VALON MORTGAGE", etc.
-- Several rows may share a merchant_key; `amount` then picks which property a
-- given payment belongs to (closest amount wins, so it survives escrow drift).
-- =====================================================================

-- ---- 1. Allow several properties per payee, each with an expected amount ----
alter table public.property_rules add column if not exists amount numeric(12,2);
alter table public.property_rules drop constraint if exists property_rules_pkey;
alter table public.property_rules add primary key (user_id, merchant_key, property_id);

-- ---- 2. Seed the rules we know ---------------------------------------
-- VALON services all four mortgages -> split by payment amount.
-- POINTE O' WOODS is 410 Brookview's HOA only -> no amount needed.
insert into public.property_rules (user_id, merchant_key, property_id, category, amount)
select o.user_id, v.merchant_key, p.id, v.category, v.amount
from (select user_id from public.accounts limit 1) o
cross join (values
  ('valon',    '701 Zlotkin Cir',  'mortgage', 1220.80),
  ('valon',    '705 Zlotkin Cir',  'mortgage', 1273.26),
  ('valon',    '706 Zlotkin Cir',  'mortgage', 1253.07),
  ('valon',    '410 Brookview Ct', 'mortgage', 1254.34),
  ('pointe o', '410 Brookview Ct', 'hoa',      386.00)
) as v(merchant_key, prop_name, category, amount)
join public.properties p on p.name = v.prop_name
where not exists (
  select 1 from public.property_rules r
  where r.merchant_key = v.merchant_key and r.property_id = p.id
);

-- ---- 2b. Briarwood HOA: three identical $275 bills, one per Zlotkin condo ----
-- Confirmed from the data: 3 × $275.00 posted the same day each month. They're
-- indistinguishable by amount, so all three rules carry 275.00 and the app
-- detects the tie and spreads the three payments one-per-property (each condo
-- ends up with exactly $275/mo, which is the truth).
insert into public.property_rules (user_id, merchant_key, property_id, category, amount)
select o.user_id, 'briarwood', p.id, 'hoa', 275.00
from (select user_id from public.accounts limit 1) o
join public.properties p on p.name in ('701 Zlotkin Cir', '705 Zlotkin Cir', '706 Zlotkin Cir')
where not exists (
  select 1 from public.property_rules r
  where r.merchant_key = 'briarwood' and r.property_id = p.id
);

-- ---- 3. (reference) Briarwood lookup --------------------------------
-- Left out on purpose: assigning all three to one property would be WRONG.
-- First find the real per-unit amounts:
--
--   select transaction_date, amount, description
--   from public.transactions
--   where description ilike '%briarwood%'
--   order by transaction_date desc limit 30;
--
-- Then fill the amounts in and run:
--
-- insert into public.property_rules (user_id, merchant_key, property_id, category, amount)
-- select o.user_id, v.merchant_key, p.id, v.category, v.amount
-- from (select user_id from public.accounts limit 1) o
-- cross join (values
--   ('briarwood', '701 Zlotkin Cir', 'hoa', 000.00),
--   ('briarwood', '705 Zlotkin Cir', 'hoa', 000.00),
--   ('briarwood', '706 Zlotkin Cir', 'hoa', 000.00)
-- ) as v(merchant_key, prop_name, category, amount)
-- join public.properties p on p.name = v.prop_name
-- where not exists (select 1 from public.property_rules r
--                   where r.merchant_key = v.merchant_key and r.property_id = p.id);
--
-- If all three HOA fees are the SAME amount they can't be told apart from the
-- bank data — in that case assign them per-transaction in the app instead
-- (the totals work out the same either way).

-- ---- 4. Check ---------------------------------------------------------
-- select r.merchant_key, p.name, r.category, r.amount
-- from public.property_rules r join public.properties p on p.id = r.property_id
-- order by r.merchant_key, r.amount;
