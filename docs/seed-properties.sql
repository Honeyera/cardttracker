-- =====================================================================
-- Adds loan detail columns, then seeds the four investment properties.
-- Run AFTER docs/setup-properties.sql, in the PERSONAL project
-- (cihandjyoojthqjfqarf). Idempotent: re-running won't duplicate rows.
--
-- Balances are the servicer's figures (more current than the portfolio
-- table). Once you link each loan via Plaid, the live balance takes over
-- and the principal/interest split recomputes itself each month.
-- =====================================================================

-- ---- 1. Extra loan columns ------------------------------------------
alter table public.properties add column if not exists mortgage_escrow        numeric(12,2);
alter table public.properties add column if not exists loan_number            text;
alter table public.properties add column if not exists loan_origination_date  date;
alter table public.properties add column if not exists loan_maturity_date     date;

-- ---- 2. Seed the four properties ------------------------------------
-- user_id is taken from the owner of the synced accounts, so this works when
-- run from the SQL editor (where auth.uid() is null).
insert into public.properties (
  user_id, name, address, status,
  purchase_price, purchase_date, current_value,
  target_rent, rent_due_day,
  mortgage_original, mortgage_balance, mortgage_rate, mortgage_payment, mortgage_escrow,
  loan_number, loan_origination_date, loan_maturity_date,
  sort_order, notes
)
select o.user_id, v.*
from (select user_id from public.accounts limit 1) o,
(values
  ('701 Zlotkin Cir',  '701 Zlotkin Cir, Freehold, NJ 07728',        'active',
   165000.00, date '2019-04-01', 310700.00,
   1850.00, 1,
   123750.00, 106757.52, 5.250, 1220.80, 537.44,
   '5868892741', date '2019-04-15', date '2049-05-01',
   1, 'Condo · 2bd/2ba · 1,311 sqft · built 1987'),

  ('705 Zlotkin Cir',  '705 Zlotkin Cir, Freehold, NJ 07728',        'active',
   175000.00, date '2019-12-01', 351500.00,
   1950.00, 1,
   130000.00, 115374.19, 5.375, 1273.26, 545.29,
   '2863170671', date '2019-12-20', date '2050-01-01',
   2, 'Condo · 2bd/1.5ba · 1,311 sqft · built 1987'),

  ('706 Zlotkin Cir',  '706 Zlotkin Cir, Freehold, NJ 07728',        'active',
   185500.00, date '2019-01-01', 353000.00,
   1764.00, 1,
   127500.00, 110028.80, 5.250, 1253.07, 549.01,
   '2779623784', date '2019-04-15', date '2049-05-01',
   3, 'Condo · 2bd/2ba · 1,311 sqft · built 1987'),

  ('410 Brookview Ct', '410 Brookview Ct, Howell Township, NJ 07731', 'active',
   180000.00, date '2019-01-01', 325400.00,
   2400.00, 1,
   132375.00, 114280.39, 5.250, 1254.34, 523.36,
   '3102987166', date '2019-04-02', date '2049-05-01',
   4, 'Condo · 2bd/2ba · 1,044 sqft · built 1986')
) as v(
  name, address, status,
  purchase_price, purchase_date, current_value,
  target_rent, rent_due_day,
  mortgage_original, mortgage_balance, mortgage_rate, mortgage_payment, mortgage_escrow,
  loan_number, loan_origination_date, loan_maturity_date,
  sort_order, notes
)
where not exists (select 1 from public.properties p where p.name = v.name);

-- ---- 3. Check ---------------------------------------------------------
-- select name, target_rent, mortgage_payment, mortgage_escrow, mortgage_balance,
--        current_value - coalesce(mortgage_balance,0) as equity
-- from public.properties order by sort_order;
