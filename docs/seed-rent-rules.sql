-- =====================================================================
-- Rent payee → property rules. Run AFTER seed-property-rules.sql. Idempotent.
--
-- Derived from the actual TD deposits:
--   APARTMENTS.COM APTS FIORE  $2,400.00  -> 410 Brookview
--   APARTMENTS.COM APTS DE     $1,950.00  -> 705 Zlotkin
--   SANTANDER BANK PAYMENT     $1,850.00  -> 701 Zlotkin
--   N.J. DEPARTMENT RENTAL AST   $929.20  -> 706 Zlotkin  (assistance portion)
--   Zelle KAMILA KAFIZOVA        $935.00  -> 706 Zlotkin  (tenant portion)
--
-- 706's rent arrives as TWO payments (assistance + tenant) = $1,864.20/mo.
-- Both land in the same "rent month": the NJ payment arrives late in the month
-- and the app already rolls rent from the last 10 days into the NEXT month, so
-- it pairs up with the tenant's Zelle at the start of that month.
--
-- Note "APARTMENTS.COM" serves two different units, so the rules key on the
-- distinguishing part of the description (fiore / apts de), not the vendor.
-- =====================================================================

insert into public.property_rules (user_id, merchant_key, property_id, category, amount)
select o.user_id, v.merchant_key, p.id, v.category, v.amount
from (select user_id from public.accounts limit 1) o
cross join (values
  ('fiore',       '410 Brookview Ct', 'rent', 2400.00),
  ('apts de',     '705 Zlotkin Cir',  'rent', 1950.00),
  ('santander',   '701 Zlotkin Cir',  'rent', 1850.00),
  ('rental ast',  '706 Zlotkin Cir',  'rent',  929.20),
  ('kafizova',    '706 Zlotkin Cir',  'rent',  935.00)
) as v(merchant_key, prop_name, category, amount)
join public.properties p on p.name = v.prop_name
where not exists (
  select 1 from public.property_rules r
  where r.merchant_key = v.merchant_key and r.property_id = p.id
);

-- ---- Optional: 706's expected rent ----------------------------------
-- The property record says $1,764/mo but actual receipts are $1,864.20
-- ($929.20 + $935.00). If $1,864.20 is the current rent, align the target so
-- the rent roll reads "Paid" instead of showing a surplus:
--
-- update public.properties set target_rent = 1864.20 where name = '706 Zlotkin Cir';

-- ---- Check ------------------------------------------------------------
-- select r.merchant_key, p.name, r.category, r.amount
-- from public.property_rules r join public.properties p on p.id = r.property_id
-- order by r.category, r.amount;
