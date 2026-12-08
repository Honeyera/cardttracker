import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { CardColor } from '@/types/creditCard';

// These tables/columns are populated by the external finance sync (ChatGPT →
// Plaid → Supabase) and are not in the generated types.ts, so we query through
// an untyped client and map into the interfaces below.
const db = supabase as any;

export type AccountType = 'checking' | 'savings' | 'credit_card' | string;

export interface FinanceAccount {
  id: string;
  name: string;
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
}

// A credit card enriched with the finance-sync fields (statement/payment info)
// that the basic useCreditCards() hook does not expose.
export interface FinanceCard {
  id: string;
  name: string;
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
const ACCOUNT_NAME_OVERRIDES: Record<string, string> = {
  '4136': 'HONEYERA Bank Account', // Bank of America
  '3609': 'TidyTeds Bank Account', // Chase BUS COMPLETE CHK
  '8375': 'BeeDecor Bank Account', // Mercury Checking
};

// Brand/company each bank account belongs to (banks carry no company field in the
// synced data), keyed by last-4.
const ACCOUNT_COMPANY: Record<string, string> = {
  '4136': 'HONEYERA',    // Bank of America ••4136
  '8375': 'BeeDecor',    // Mercury ••8375
  '2521': 'TIDYCUBBIES', // Mercury ••2521
  '3609': 'TIDYCUBBIES', // Chase ••3609
};

// Mapped owner for a card (ID pin first, then last-4) — the DB owner_name is a
// Plaid placeholder (the institution), so UIs should use this instead.
export const cardOwnerName = (id: string, lastDigits: string | null | undefined): string | null =>
  CARD_OWNER_BY_ID[id] ?? CARD_OWNER_OVERRIDES[last4(lastDigits)] ?? null;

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

// Personal cards excluded from the business dashboard entirely — hidden from
// tiles, totals, transactions, and the Points page, even if a future Amex
// re-link shares them again.
export const HIDDEN_CARD_LAST4 = new Set(['5004', '9008']);

// Two different Amex cards end in 1002, so last-4 alone can't label them —
// these rows are pinned by their (stable) database id and win over the
// last-4 maps below.
const CARD_OWNER_BY_ID: Record<string, string> = {
  '63379960-1198-4d4e-92df-58623d917bdf': 'Leo Mezbizer', // •11002 (HONEYERA)
  '5e67716c-96b3-47b1-ba90-c303fb69eb51': 'Tomer David',  // •61002 (TIDYCUBBIES)
};
const CARD_COMPANY_BY_ID: Record<string, string> = {
  '63379960-1198-4d4e-92df-58623d917bdf': 'HONEYERA',
  '5e67716c-96b3-47b1-ba90-c303fb69eb51': 'TIDYCUBBIES',
};

// Points screenshots show the full 5-digit Amex ending; the DB only has the
// 4-digit mask, so the duplicate-1002 cards are resolved via this pin.
export const CARD_ID_BY_FIVE_DIGITS: Record<string, string> = {
  '11002': '63379960-1198-4d4e-92df-58623d917bdf', // Leo (HONEYERA)
  '61002': '5e67716c-96b3-47b1-ba90-c303fb69eb51', // Tomer (TIDYCUBBIES)
};

// Reverse of the pin above, used to DISPLAY the full 5-digit ending (Plaid only
// stores the 4-digit mask, which is ambiguous for the two •1002 cards).
export const FIVE_DIGITS_BY_CARD_ID: Record<string, string> = Object.fromEntries(
  Object.entries(CARD_ID_BY_FIVE_DIGITS).map(([digits, id]) => [id, digits]),
);

const CARD_OWNER_OVERRIDES: Record<string, string> = {
  '1001': 'Leo Mezbizer',
  '2001': 'Leo Mezbizer',
  '1004': 'Leo Mezbizer',
  '2005': 'Leo Mezbizer',
  '1012': 'Leo Mezbizer',
  '1008': 'Tomer David',
  '1007': 'Tomer David',
  '1003': 'Tomer David',
  '0099': 'Tomer David',
};
const CARD_COMPANY_OVERRIDES: Record<string, string> = {
  '1001': 'HONEYERA',
  '1003': 'HONEYERA',
  '1004': 'TIDYCUBBIES',
  '1007': 'HONEYERA',
  '1008': 'HONEYERA',
  '2001': 'BeeDecor',
  '2005': 'HONEYERA',
  '0099': 'HONEYERA',
  '1012': 'HONEYERA',
};

// Display color for a card anywhere in the app (same scheme as the dashboard
// tiles): explicit last-4 pin first, else derived from the card/issuer name.
export const cardDisplayColor = (
  name: string | null,
  company: string | null,
  lastDigits: string | null | undefined,
): CardColor => CARD_COLOR_OVERRIDES[last4(lastDigits)] ?? brandCardColor(name, company);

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
        name: ACCOUNT_NAME_OVERRIDES[last4(a.last_four)] ?? a.name,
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
      }));
    },
  });

  const transactionsQuery = useQuery({
    queryKey: ['finance', 'transactions', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<FinanceTransaction[]> => {
      // Supabase/PostgREST caps each request at 1000 rows, so page through
      // until a short page comes back to load the full history.
      const pageSize = 1000;
      const rows: any[] = [];
      for (let offset = 0; offset < 100000; offset += pageSize) {
        const { data, error } = await db
          .from('transactions')
          .select('*')
          .order('transaction_date', { ascending: false })
          .range(offset, offset + pageSize - 1);
        if (error) throw error;
        rows.push(...(data ?? []));
        if (!data || data.length < pageSize) break;
      }
      return rows.map((t: any) => ({
        id: t.id,
        accountId: t.account_id ?? null,
        creditCardId: t.credit_card_id ?? null,
        date: t.transaction_date,
        description: t.description ?? '',
        merchantName: t.merchant_name ?? null,
        amount: num(t.amount),
        type: t.transaction_type ?? 'expense',
        category: t.category ?? null,
        isPending: t.is_pending ?? false,
        isRecurring: t.is_recurring ?? false,
      }));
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
        name: c.name,
        companyName: CARD_COMPANY_BY_ID[c.id] ?? CARD_COMPANY_OVERRIDES[last4(c.last_four)] ?? c.company_name ?? null,
        // c.owner_name is a Plaid placeholder (the institution name), so prefer
        // our explicit map and otherwise show nothing rather than the bank name.
        ownerName: CARD_OWNER_BY_ID[c.id] ?? CARD_OWNER_OVERRIDES[last4(c.last_four)] ?? null,
        lastFour: FIVE_DIGITS_BY_CARD_ID[c.id] ?? c.last_four ?? null,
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

  // Strip hidden (personal) cards and their transactions from everything the
  // dashboard consumes.
  const allCards = cardsQuery.data ?? [];
  const hiddenCardIds = new Set(
    allCards.filter((c) => HIDDEN_CARD_LAST4.has(last4(c.lastFour))).map((c) => c.id),
  );

  return {
    accounts: accountsQuery.data ?? [],
    transactions: (transactionsQuery.data ?? []).filter(
      (t) => !t.creditCardId || !hiddenCardIds.has(t.creditCardId),
    ),
    cards: allCards.filter((c) => !hiddenCardIds.has(c.id)),
    alerts: alertsQuery.data ?? [],
    forecast: forecastQuery.data ?? [],
    snapshots: snapshotsQuery.data ?? [],
    availablePoints: pointsQuery.data ?? new Map<string, number>(),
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
