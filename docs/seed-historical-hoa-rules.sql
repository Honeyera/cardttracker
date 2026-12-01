-- =====================================================================
-- Historical HOA payee variants found in the TD CSV history.
-- Run AFTER import-td-history.sql (harmless before -- the rules just sit idle).
-- Idempotent.
--
-- The 410 Brookview HOA changed its bank description partway through 2025:
--   Jan-Aug 2025   "POINT O'WOODS CONDOPMT"    $372.00   x8
--   Sep 2025-now   "POINTE O' WOODS ONLINEPAY" $386.00 and others
--
-- Note the spelling: POINT vs POINTE. The seeded rule key is 'pointe o', and
-- "point o'woods" does NOT contain "pointe o" (there's no 'e' before the
-- space), so all 8 historical payments would land in "Needs a property".
-- The two keys are disjoint, so this rule cannot double-match the new name.
--
-- Briarwood needs nothing: it's already registered against all three Zlotkin
-- condos, so the older $230.00 (and $117.25) amounts fall outside the
-- tolerance guard, tie, and spread one-per-property -- which is correct, since
-- all three pay the same HOA.
-- =====================================================================

insert into public.property_rules (user_id, merchant_key, property_id, category, amount)
select p.user_id, 'point o', p.id, 'hoa', 372.00
from public.properties p
where p.name = '410 Brookview Ct'
  and not exists (
    select 1 from public.property_rules r
    where r.merchant_key = 'point o' and r.property_id = p.id
  );

-- ---- Check: expect 'point o' 372.00 and 'pointe o' 386.00, both -> 410 ----
select r.merchant_key, p.name, r.category, r.amount
from public.property_rules r
join public.properties p on p.id = r.property_id
where r.category = 'hoa'
order by r.merchant_key, r.amount;
