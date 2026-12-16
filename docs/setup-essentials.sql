-- =====================================================================
-- "Essentials" overrides — per-payee Essential / Discretionary classification.
-- Run once in the PERSONAL project (cihandjyoojthqjfqarf). Idempotent.
--
-- The Essentials panel classifies spending automatically from Plaid's category
-- (rent, utilities, loans, medical, groceries, fuel, childcare = essential;
-- everything else = discretionary), so it works with zero setup. This table
-- only stores the exceptions the owner corrects by hand.
--
-- Separate from merchant_tags on purpose: that one answers "whose money is
-- this" (personal / property / business), this one answers "could I stop
-- paying it". A payee needs both, independently.
-- =====================================================================

create table if not exists public.merchant_essential (
  user_id      uuid not null references auth.users(id) on delete cascade,
  merchant_key text not null,
  level        text not null check (level in ('essential', 'discretionary')),
  updated_at   timestamptz not null default now(),
  primary key (user_id, merchant_key)
);

alter table public.merchant_essential enable row level security;

drop policy if exists "own merchant_essential" on public.merchant_essential;
create policy "own merchant_essential" on public.merchant_essential
  for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ---- Check -----------------------------------------------------------
-- select merchant_key, level from public.merchant_essential order by level, merchant_key;
