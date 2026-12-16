import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { CardColor } from '@/types/creditCard';

// Stable empty map: a fresh Map() each render would invalidate downstream memos.
const EMPTY_ESSENTIAL = new Map<string, 'essential' | 'discretionary'>();

// These tables/columns are populated by the external finance sync (ChatGPT →
// Plaid → Supabase) and are not in the generated types.ts, so we query through
// an untyped client and map into the interfaces below.
const db = supabase as any;

export type AccountType = 'checking' | 'savings' | 'credit_card' | string;
export type TxnTag = 'personal' | 'property' | 'business';

export interface FinanceAccount {
  id: string;
  userId: string; // row owner — used to tell the owner apart from granted viewers
  name: string; // display name: user override (display_name) if set, else the synced name
  hasNameOverride: boolean; // true when display_name is set, so we can offer "reset to automatic"
  institution: string | null;
  accountType: AccountType;
  accountSubtype: string | null;
  lastFour: string | null;
  currentBalance: number;
  availableBalance: number;
  creditLimit: number | null;
  isActive: boolean;
  company: string | null;
  updatedAt: string | null;
  logoUrl: string | null;
}

export type TransactionDirection = 'expense' | 'income' | 'payment' | 'transfer' | string;

export interface FinanceTransaction {
  id: string;
  accountId: string | null;
  creditCardId: string | null;
  date: string; // YYYY-MM-DD
  description: string;
  merchantName: string | null;
  amount: number; // always positive; direction given by `type`
  type: TransactionDirection;
  category: string | null;
  isPending: boolean;
  isRecurring: boolean;
  createdAt: string | null; // when the row was synced into our DB (not the posting date)
}

// A credit card enriched with the finance-sync fields (statement/payment info)
// that the basic useCreditCards() hook does not expose.
export interface FinanceCard {
  id: string;
  name: string; // display name: user override (display_name) if set, else the synced name
  hasNameOverride: boolean; // true when display_name is set, so we can offer "reset to automatic"
  companyName: string | null;
  ownerName: string | null;
  lastFour: string | null;
  color: string;
  creditLimit: number;
  currentBalance: number; // statement balance due
  totalBalance: number; // full amount owed
  statementDay: number | null; // day of month the statement closes
  dueDay: number | null; // day of month payment is due
  lastStatementDate: string | null;
  lastStatementBalance: number | null;
  minimumPayment: number | null;
  nextPaymentDueDate: string | null;
  lastPaymentDate: string | null;
  lastPaymentAmount: number | null;
  purchaseApr: number | null;
  isOverdue: boolean;
  paymentStatus: string | null;
  syncedAt: string | null;
  logoUrl: string | null;
  tileColor: string | null; // user-set custom hex; overrides the auto color
}

export interface FinanceAlert {
  id: string;
  alertType: string | null;
  severity: string | null;
  title: string | null;
  message: string | null;
  status: string | null;
  creditCardId: string | null;
  accountId: string | null;
  triggeredAt: string | null;
}

export interface ForecastPoint {
  date: string; // YYYY-MM-DD
  projectedBalance: number;
  expectedInflow: number;
  expectedOutflow: number;
  projectedNet: number;
}

export interface BalanceSnapshot {
  accountId: string;
  date: string; // YYYY-MM-DD
  currentBalance: number;
  availableBalance: number;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// Friendly display-name overrides for accounts, keyed by last-4 (Plaid external_id
// changes when a bank is re-linked, so last-4 is the stable key). The finance sync
// overwrites the `name` column each sync, so names are applied here at read time.
const ACCOUNT_NAME_OVERRIDES: Record<string, string> = {};

// Brand/company each bank account belongs to (banks carry no company field in the
// synced data), keyed by last-4.
const ACCOUNT_COMPANY: Record<string, string> = {};

// Tile color per card. Plaid doesn't give a brand color, so we derive one from
// the card/issuer name. To pin a specific card to a specific color, add its
// last_four here (overrides the brand default).
const CARD_COLOR_OVERRIDES: Record<string, CardColor> = {};

// Plaid doesn't provide the cardholder's name or which business entity a card
// belongs to, so (like ACCOUNT_COMPANY for banks) we map them here. Keyed by the
// LAST 4 digits of the mask — Amex shows a 5-digit group (e.g. 71001), so we
// match on the trailing 4 (1001) to be robust to 4- or 5-digit masks.
// Company names use the same casing as ACCOUNT_COMPANY so cards group with their
// company's bank accounts in the Company filter.
const last4 = (lf: string | null | undefined): string => String(lf ?? '').slice(-4);

const CARD_OWNER_OVERRIDES: Record<string, string> = {};
const CARD_COMPANY_OVERRIDES: Record<string, string> = {};

function brandCardColor(name: string | null, company: string | null): CardColor {
  const s = `${name ?? ''} ${company ?? ''}`.toLowerCase();
  if (s.includes('amex') || s.includes('american express') || s.includes('gold') || s.includes('platinum')) return 'gold';
  if (s.includes('sapphire') || s.includes('ultimate rewards') || s.includes('chase')) return 'navy';
  if (s.includes('bank of america') || s.includes('cash rewards') || s.includes('customized')) return 'ocean';
  if (s.includes('mercury')) return 'teal';
  if (s.includes('capital one') || s.includes('venture') || s.includes('quicksilver')) return 'rose';
  if (s.includes('citi') || s.includes('double cash')) return 'slate';
  return 'navy';
}

export function useFinanceData() {
  const { user } = useAuth();

  const accountsQuery = useQuery({
    queryKey: ['finance', 'accounts', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<FinanceAccount[]> => {
      const { data, error } = await db
        .from('accounts')
        .select('*')
        .order('current_balance', { ascending: false });
      if (error) throw error;
      return (data ?? []).map((a: any) => ({
        id: a.id,
        userId: a.user_id,
        // Prefer the user's explicit display_name (sync never touches it), then
        // the hardcoded override map, then the synced name.
        name: (a.display_name ?? '').trim() || ACCOUNT_NAME_OVERRIDES[last4(a.last_four)] || a.name,
        hasNameOverride: (a.display_name ?? '').trim().length > 0,
        institution: a.institution_name ?? null,
        accountType: a.account_type,
        accountSubtype: a.account_subtype ?? null,
        lastFour: a.last_four ?? null,
        currentBalance: num(a.current_balance),
        availableBalance: num(a.available_balance),
        creditLimit: a.credit_limit == null ? null : num(a.credit_limit),
        isActive: a.is_active ?? true,
        company: ACCOUNT_COMPANY[last4(a.last_four)] ?? null,
        updatedAt: a.updated_at ?? null,
        logoUrl: a.logo_url ?? null,
      }));
    },
  });

  const transactionsQuery = useQuery({
    queryKey: ['finance', 'transactions', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<FinanceTransaction[]> => {
      // Supabase/PostgREST caps each request at 1000 rows. Ask for the exact
      // count alongside the first page so the rest can be fetched in PARALLEL —
      // walking them sequentially discovered the end one round trip at a time,
      // which got slow once the TD history import pushed this past 2k rows.
      //
      // The secondary sort on id matters: transaction_date alone is not unique
      // (four mortgages post the same day), and an unstable sort across separate
      // page requests can duplicate or drop rows at the page boundaries.
      const pageSize = 1000;
      const page = (from: number, count?: 'exact') =>
        db
          .from('transactions')
          .select('*', count ? { count } : undefined)
          .order('transaction_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, from + pageSize - 1);

      const first = await page(0, 'exact');
      if (first.error) throw first.error;
      const rows: any[] = [...(first.data ?? [])];
      if (first.count == null) {
        // No count header: fall back to sequential paging rather than assume
        // one page is the whole history (that would silently hide everything
        // older than the newest 1000 transactions).
        for (let offset = pageSize; rows.length === offset; offset += pageSize) {
          const r = await page(offset);
          if (r.error) throw r.error;
          rows.push(...(r.data ?? []));
        }
      } else if (first.count > pageSize) {
        const rest = [];
        for (let offset = pageSize; offset < first.count; offset += pageSize) rest.push(page(offset));
        for (const r of await Promise.all(rest)) {
          if (r.error) throw r.error;
          rows.push(...(r.data ?? []));
        }
      }
      return rows.map((t: any) => {
        const description = t.description ?? '';
        let type = t.transaction_type ?? 'expense';
        // A BofA "Access Check" is a convenience check drawn against the credit
        // line (like a balance transfer / cash advance) — NOT a purchase. Treat it
        // as a transfer so it doesn't count as spend (same as balance transfers).
        if (t.credit_card_id && type === 'expense' && /access\s*check/i.test(description)) {
          type = 'transfer';
        }
        return {
          id: t.id,
          accountId: t.account_id ?? null,
          creditCardId: t.credit_card_id ?? null,
          date: t.transaction_date,
          description,
          merchantName: t.merchant_name ?? null,
          amount: num(t.amount),
          type,
          category: t.category ?? null,
          isPending: t.is_pending ?? false,
          isRecurring: t.is_recurring ?? false,
          createdAt: t.created_at ?? null,
        };
      });
    },
  });

  const cardsQuery = useQuery({
    queryKey: ['finance', 'cards', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<FinanceCard[]> => {
      const { data, error } = await db
        .from('credit_cards')
        .select('*')
        .order('display_order', { ascending: true });
      if (error) throw error;
      return (data ?? []).map((c: any) => ({
        id: c.id,
        // Prefer the user's explicit display_name; Plaid sync keeps overwriting
        // c.name, but the override is never touched by sync.
        name: (c.display_name ?? '').trim() || c.name,
        hasNameOverride: (c.display_name ?? '').trim().length > 0,
        companyName: CARD_COMPANY_OVERRIDES[last4(c.last_four)] ?? c.company_name ?? null,
        // c.owner_name is a Plaid placeholder (the institution name), so prefer
        // our explicit map and otherwise show nothing rather than the bank name.
        ownerName: CARD_OWNER_OVERRIDES[last4(c.last_four)] ?? null,
        lastFour: c.last_four ?? null,
        color: CARD_COLOR_OVERRIDES[c.last_four] ?? (c.network as CardColor) ?? brandCardColor(c.name, c.company_name),
        creditLimit: num(c.credit_limit),
        currentBalance: num(c.current_balance),
        totalBalance: num(c.total_balance),
        statementDay: c.statement_date ?? null,
        dueDay: c.due_date ?? null,
        lastStatementDate: c.last_statement_date ?? null,
        lastStatementBalance: c.last_statement_balance == null ? null : num(c.last_statement_balance),
        minimumPayment: c.minimum_payment == null ? null : num(c.minimum_payment),
        nextPaymentDueDate: c.next_payment_due_date ?? null,
        lastPaymentDate: c.last_payment_date ?? null,
        lastPaymentAmount: c.last_payment_amount == null ? null : num(c.last_payment_amount),
        purchaseApr: c.purchase_apr == null ? null : num(c.purchase_apr),
        isOverdue: c.is_overdue ?? false,
        paymentStatus: c.payment_status ?? null,
        syncedAt: c.finance_synced_at ?? null,
        logoUrl: c.logo_url ?? null,
        tileColor: c.tile_color ?? null,
      }));
    },
  });

  const alertsQuery = useQuery({
    queryKey: ['finance', 'alerts', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<FinanceAlert[]> => {
      const { data, error } = await db
        .from('alerts')
        .select('*')
        .order('triggered_at', { ascending: false })
        .limit(50);
      if (error) throw error;
      return (data ?? []).map((a: any) => ({
        id: a.id,
        alertType: a.alert_type ?? null,
        severity: a.severity ?? null,
        title: a.title ?? null,
        message: a.message ?? null,
        status: a.status ?? null,
        creditCardId: a.credit_card_id ?? null,
        accountId: a.account_id ?? null,
        triggeredAt: a.triggered_at ?? null,
      }));
    },
  });

  const forecastQuery = useQuery({
    queryKey: ['finance', 'forecast', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<ForecastPoint[]> => {
      const { data, error } = await db
        .from('cashflow_forecast')
        .select('*')
        .order('forecast_date', { ascending: true });
      if (error) throw error;
      return (data ?? []).map((f: any) => ({
        date: f.forecast_date,
        projectedBalance: num(f.projected_balance),
        expectedInflow: num(f.expected_inflow),
        expectedOutflow: num(f.expected_outflow),
        projectedNet: num(f.projected_net_cashflow),
      }));
    },
  });

  const snapshotsQuery = useQuery({
    queryKey: ['finance', 'snapshots', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<BalanceSnapshot[]> => {
      const { data, error } = await db
        .from('balance_snapshots')
        .select('account_id, snapshot_date, current_balance, available_balance')
        .order('snapshot_date', { ascending: true });
      if (error) throw error;
      return (data ?? []).map((s: any) => ({
        accountId: s.account_id,
        date: s.snapshot_date,
        currentBalance: num(s.current_balance),
        availableBalance: num(s.available_balance),
      }));
    },
  });

  const pointsQuery = useQuery({
    queryKey: ['finance', 'card_points', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<Map<string, number>> => {
      const { data, error } = await db
        .from('card_available_points')
        .select('card_id, available_points');
      if (error) throw error;
      const m = new Map<string, number>();
      for (const r of (data ?? [])) m.set(r.card_id, num(r.available_points));
      return m;
    },
  });

  // Personal/Property tags, keyed by normalized merchant/payee. Applies to all
  // transactions from that merchant, so the rule persists across syncs/months.
  const merchantTagsQuery = useQuery({
    queryKey: ['finance', 'merchant_tags', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<Map<string, TxnTag>> => {
      const { data, error } = await db.from('merchant_tags').select('merchant_key, tag');
      // Table may not exist yet (before the one-time migration) — degrade to no tags.
      if (error) return new Map<string, TxnTag>();
      return new Map((data ?? []).map((r: any) => [r.merchant_key as string, r.tag as TxnTag]));
    },
  });

  // Essential / discretionary overrides, same keying as merchant_tags but a
  // separate axis: that answers "whose money is this", this answers "could I
  // stop paying it". A payee needs both, independently.
  const merchantEssentialQuery = useQuery({
    queryKey: ['finance', 'merchant_essential', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<Map<string, 'essential' | 'discretionary'>> => {
      const { data, error } = await db.from('merchant_essential').select('merchant_key, level');
      if (error) { console.error('[finance] merchant_essential query failed:', error); return new Map(); }
      return new Map((data ?? []).map((r: any) => [r.merchant_key as string, r.level as 'essential' | 'discretionary']));
    },
  });

  return {
    merchantEssential: merchantEssentialQuery.data ?? EMPTY_ESSENTIAL,
    accounts: accountsQuery.data ?? [],
    transactions: transactionsQuery.data ?? [],
    cards: cardsQuery.data ?? [],
    alerts: alertsQuery.data ?? [],
    forecast: forecastQuery.data ?? [],
    snapshots: snapshotsQuery.data ?? [],
    availablePoints: pointsQuery.data ?? new Map<string, number>(),
    merchantTags: merchantTagsQuery.data ?? new Map<string, TxnTag>(),
    loading: accountsQuery.isLoading || transactionsQuery.isLoading || cardsQuery.isLoading,
    error: accountsQuery.error || transactionsQuery.error || cardsQuery.error,
    // Most recent sync across cards (finance_synced_at) and accounts (updated_at).
    lastSyncedAt: [
      ...(cardsQuery.data ?? []).map((c) => c.syncedAt),
      ...(accountsQuery.data ?? []).map((a) => a.updatedAt),
    ].reduce<string | null>((latest, ts) => {
      if (!ts) return latest;
      return !latest || ts > latest ? ts : latest;
    }, null),
  };
}
