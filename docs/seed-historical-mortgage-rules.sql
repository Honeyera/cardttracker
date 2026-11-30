-- =====================================================================
-- Historical mortgage servicer (Mr. Cooper / NSM) rules.
-- Run AFTER import-td-history.sql. Idempotent.
--
-- Before VALON, the four loans were serviced by "NSM DBA MR.COOPER".
-- Those 64 payments match no existing rule, so without this they'd import
-- as unassigned and your 2025 property costs would look far too low.
--
-- The amounts are deliberately left NULL. We know structurally that four
-- payments post the same day, one per property — but NOT which amount belongs
-- to which loan (the escrow ordering changed between eras, so inferring it from
-- the amounts would be a guess). A NULL amount makes every rule equally likely,
-- and the app then spreads the four same-day payments ONE PER PROPERTY.
--
-- Result: portfolio totals are exact; the per-property split for the historical
-- period is approximate (up to ~$110/mo between properties) until the real
-- mapping is supplied. To make it exact, get each loan's payment amount for
-- (say) July 2026 from the servicer and replace these with amount-specific
-- rules, exactly like the current VALON ones.
-- =====================================================================

insert into public.property_rules (user_id, merchant_key, property_id, category, amount)
select o.user_id, 'cooper', p.id, 'mortgage', null
from (select user_id from public.accounts limit 1) o
join public.properties p
  on p.name in ('701 Zlotkin Cir', '705 Zlotkin Cir', '706 Zlotkin Cir', '410 Brookview Ct')
where not exists (
  select 1 from public.property_rules r
  where r.merchant_key = 'cooper' and r.property_id = p.id
);

-- ---- Check ------------------------------------------------------------
-- select r.merchant_key, p.name, r.category, r.amount
-- from public.property_rules r join public.properties p on p.id = r.property_id
-- order by r.merchant_key, r.amount nulls first;
