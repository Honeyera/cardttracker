-- =====================================================================
-- Investment Properties — data model for the /properties page.
-- Run ONCE in the PERSONAL Supabase project (cihandjyoojthqjfqarf) SQL editor.
-- Idempotent and safe to re-run.
--
-- Four tables:
--   properties           one row per investment property (+ the manual figures
--                        that unlock equity / cap rate / cash-on-cash)
--   property_tenants     tenants & leases per property
--   property_rules       payee -> property auto-attribution ("VALON" -> Prop A).
--                        Tag a payee once and every past/future txn follows.
--   transaction_property per-transaction override for shared payees
--                        (Home Depot one month is Prop A, next month Prop B)
--
-- Everything is owner-only (RLS: auth.uid() = user_id), so granted viewers of
-- other accounts never see property data.
-- =====================================================================

-- ---- 1. Properties ---------------------------------------------------
create table if not exists public.properties (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null default auth.uid(),
  name              text not null,                 -- nickname, e.g. "Briarwood"
  address           text,
  status            text not null default 'active' -- active | vacant | sold
                    check (status in ('active','vacant','sold')),
  -- Manual investment figures (drive equity / cap rate / cash-on-cash)
  purchase_price    numeric(14,2),
  purchase_date     date,
  current_value     numeric(14,2),
  -- Rent expectations (drive the rent roll)
  target_rent       numeric(12,2),
  rent_due_day      int check (rent_due_day between 1 and 31),
  -- Mortgage: link the synced loan account once available, plus manual terms
  mortgage_account_id uuid references public.accounts(id) on delete set null,
  mortgage_original   numeric(14,2),
  mortgage_balance    numeric(14,2),   -- manual fallback if no linked account
  mortgage_rate       numeric(6,3),
  mortgage_payment    numeric(12,2),
  notes             text,
  sort_order        int not null default 0,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists properties_user_idx on public.properties (user_id, sort_order);

-- ---- 2. Tenants / leases --------------------------------------------
create table if not exists public.property_tenants (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  name         text not null,
  email        text,
  phone        text,
  lease_start  date,
  lease_end    date,
  monthly_rent numeric(12,2),
  deposit      numeric(12,2),
  is_active    boolean not null default true,
  notes        text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists property_tenants_prop_idx on public.property_tenants (property_id);

-- ---- 3. Payee -> property rules (auto-attribution) -------------------
-- merchant_key matches the same normalized payee key the dashboard already uses
-- for Personal/Property/Business tagging, so one tag covers all its transactions.
create table if not exists public.property_rules (
  user_id      uuid not null default auth.uid(),
  merchant_key text not null,
  property_id  uuid not null references public.properties(id) on delete cascade,
  category     text,            -- optional forced category (see list below)
  updated_at   timestamptz not null default now(),
  primary key (user_id, merchant_key)
);

-- ---- 4. Per-transaction override ------------------------------------
-- Wins over the payee rule. property_id NULL means "explicitly not a property
-- expense", so you can exclude a one-off without untagging the whole payee.
create table if not exists public.transaction_property (
  user_id        uuid not null default auth.uid(),
  transaction_id uuid not null references public.transactions(id) on delete cascade,
  property_id    uuid references public.properties(id) on delete cascade,
  category       text,
  updated_at     timestamptz not null default now(),
  primary key (user_id, transaction_id)
);

-- Category vocabulary used by both tables (kept as free text so it can grow;
-- the UI offers these, grouped for Schedule E):
--   income:  rent, other_income
--   expense: mortgage, tax, insurance, repairs, maintenance, hoa,
--            management, utilities, supplies, legal, capex, other

-- ---- 5. RLS: owner-only ---------------------------------------------
alter table public.properties           enable row level security;
alter table public.property_tenants     enable row level security;
alter table public.property_rules       enable row level security;
alter table public.transaction_property enable row level security;

do $$
declare t text;
begin
  foreach t in array array['properties','property_tenants','property_rules','transaction_property']
  loop
    execute format('drop policy if exists "own %1$s" on public.%1$I', t);
    execute format(
      'create policy "own %1$s" on public.%1$I for all to authenticated '
      'using (auth.uid() = user_id) with check (auth.uid() = user_id)', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

-- ---- 6. Keep updated_at fresh ---------------------------------------
create or replace function public.touch_updated_at()
  returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

do $$
declare t text;
begin
  foreach t in array array['properties','property_tenants','property_rules','transaction_property']
  loop
    execute format('drop trigger if exists %1$s_touch on public.%1$I', t);
    execute format('create trigger %1$s_touch before update on public.%1$I '
                   'for each row execute function public.touch_updated_at()', t);
  end loop;
end $$;

-- =====================================================================
-- After running: open the app -> Properties -> "Add property" for each one,
-- then use the Unassigned list to tag payees (VALON, Briarwood West, rent
-- payers, etc.) to the right property. Tag once; it applies to all history.
-- =====================================================================
