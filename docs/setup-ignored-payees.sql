-- =====================================================================
-- "Always ignore this payee" for the Properties inbox.
--
-- The candidate pool is every TD transaction, so after the 20-month import the
-- "Needs a property" list also contains Acorns transfers, card payments and
-- groceries. Dismissing those one at a time is hundreds of clicks, and a
-- per-transaction dismissal doesn't cover next month's identical row.
--
-- One row per payee pattern instead: matched as a lowercase SUBSTRING the same
-- way property_rules.merchant_key is, so it keeps working when the bank tacks a
-- reference number onto the description, and it silently covers future
-- transactions from the same payee.
--
-- Idempotent. Run once in the PERSONAL project (cihandjyoojthqjfqarf).
-- =====================================================================

create table if not exists public.property_ignored_payees (
  user_id      uuid not null references auth.users(id) on delete cascade,
  merchant_key text not null,
  created_at   timestamptz not null default now(),
  primary key (user_id, merchant_key)
);

alter table public.property_ignored_payees enable row level security;

drop policy if exists "own property_ignored_payees" on public.property_ignored_payees;
create policy "own property_ignored_payees" on public.property_ignored_payees
  for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ---- Check -----------------------------------------------------------
-- select merchant_key, created_at from public.property_ignored_payees order by merchant_key;
