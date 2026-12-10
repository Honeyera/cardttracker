-- =====================================================================
-- Per-property, per-year tax figures that CANNOT be derived from the bank feed.
-- Run once in the PERSONAL project (cihandjyoojthqjfqarf). Idempotent.
--
-- Why this table exists: three Schedule E numbers are invisible in the
-- transaction data, and without them the report is badly wrong.
--
--  1. mortgage_interest — only the INTEREST portion of a mortgage payment is
--     deductible (Schedule E line 12). A $1,253 VALON payment is roughly
--     $222 principal / $481 interest / $549 escrow; deducting all of it
--     overstates expenses ~2.5x. Form 1098 box 1 is the authoritative figure.
--
--  2. property_tax / insurance — these are paid BY the escrow company, so they
--     never appear as separate transactions. Left empty, Schedule E lines 16
--     and 17 read $0 despite ~$2,155/mo of escrow across the portfolio. The
--     annual escrow statement has the real disbursements.
--
--  3. land_value — land is NOT depreciable. Depreciation (line 18) is
--     (purchase price - land) / 27.5 for residential rental, and it's usually
--     the single largest deduction. The land/building split normally comes
--     from the county tax assessment ratio. Ask your CPA.
--
-- days_rented / days_personal are required at the top of Schedule E.
-- =====================================================================

create table if not exists public.property_tax_year (
  user_id           uuid not null references auth.users(id) on delete cascade,
  property_id       uuid not null references public.properties(id) on delete cascade,
  tax_year          int  not null,
  mortgage_interest numeric,   -- Form 1098 box 1
  property_tax      numeric,   -- escrow disbursement for the year
  insurance         numeric,   -- escrow disbursement for the year
  land_value        numeric,   -- non-depreciable portion of the purchase price
  days_rented       int,
  days_personal     int,
  notes             text,
  updated_at        timestamptz not null default now(),
  primary key (user_id, property_id, tax_year)
);

alter table public.property_tax_year enable row level security;

drop policy if exists "own property_tax_year" on public.property_tax_year;
create policy "own property_tax_year" on public.property_tax_year
  for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ---- Check -----------------------------------------------------------
-- select p.name, t.* from public.property_tax_year t
-- join public.properties p on p.id = t.property_id order by t.tax_year desc, p.name;
