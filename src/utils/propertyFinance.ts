import { FinanceTransaction } from '@/hooks/useFinanceData';
import type { Attribution, Property, PropertyRule } from '@/hooks/usePropertyData';

// Finance helpers for the Properties page: payee normalization, Schedule-E-style
// categories, transaction→property attribution, and per-property P&L / returns.

// Must stay identical to the dashboard's merchantKey so a payee tagged there
// (Personal/Property/Business) and a property rule here share the same key.
export function merchantKey(t: { merchantName: string | null; description: string }): string {
  const name = (t.merchantName ?? '').trim().toLowerCase();
  if (name) return name;
  let d = (t.description ?? '').toLowerCase();
  const zi = d.lastIndexOf('zelle ');
  if (zi >= 0) d = d.slice(zi + 6);
  return d.replace(/\*.*/, ' ').replace(/[#\d]{2,}/g, ' ').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

// Rent/income in = deposits and incoming transfers (tenant Zelle, assistance).
export const isRentIn = (t: FinanceTransaction) =>
  t.type === 'income' || (t.type === 'transfer' && (t.category ?? '').startsWith('transfer_in'));
// Costs out = purchases, fees, and loan/mortgage payments.
export const isCostOut = (t: FinanceTransaction) =>
  t.type === 'expense' || t.type === 'payment' || t.type === 'fee';

// Money leaving the account, INCLUDING outgoing transfers (Zelle to a handyman,
// a cheque to a contractor, an ATM withdrawal). Those are typed 'transfer', so
// isCostOut misses them — which made them impossible to tag against a property.
// They only ever count once the owner assigns them; untagged they just sit in
// the "Needs a property" inbox like any other candidate.
export const isMoneyOut = (t: FinanceTransaction) =>
  isCostOut(t) || (t.type === 'transfer' && (t.category ?? '').startsWith('transfer_out'));

export type CatKey =
  | 'rent' | 'other_income'
  | 'mortgage' | 'tax' | 'insurance' | 'repairs' | 'maintenance' | 'hoa'
  | 'management' | 'utilities' | 'supplies' | 'legal' | 'capex' | 'other';

export const INCOME_CATEGORIES: { key: CatKey; label: string }[] = [
  { key: 'rent', label: 'Rent' },
  { key: 'other_income', label: 'Other income' },
];
export const EXPENSE_CATEGORIES: { key: CatKey; label: string }[] = [
  { key: 'mortgage', label: 'Mortgage' },
  { key: 'tax', label: 'Property tax' },
  { key: 'insurance', label: 'Insurance' },
  { key: 'repairs', label: 'Repairs' },
  { key: 'maintenance', label: 'Maintenance' },
  { key: 'hoa', label: 'HOA' },
  { key: 'management', label: 'Management' },
  { key: 'utilities', label: 'Utilities' },
  { key: 'supplies', label: 'Supplies' },
  { key: 'legal', label: 'Legal & professional' },
  { key: 'capex', label: 'Capital improvement' },
  { key: 'other', label: 'Other' },
];
export const ALL_CATEGORIES = [...INCOME_CATEGORIES, ...EXPENSE_CATEGORIES];
export const catLabel = (k: string | null | undefined) =>
  ALL_CATEGORIES.find((c) => c.key === k)?.label ?? 'Other';

// NOI convention: operating expenses exclude debt service and capital spend.
const NON_OPERATING = new Set<CatKey>(['mortgage', 'capex']);
export const isOperating = (k: CatKey) => !NON_OPERATING.has(k);

// Best guess at a category from Plaid's data + the raw description.
export function deriveCategory(t: FinanceTransaction): CatKey {
  if (isRentIn(t)) return 'rent';
  const c = (t.category ?? '').toLowerCase();
  const d = `${t.description ?? ''} ${t.merchantName ?? ''}`.toLowerCase();
  if (c.includes('mortgage') || /mortgage|valon|loancare|roundpoint|mr cooper|servicing/.test(d)) return 'mortgage';
  if (/hoa|homeowner|condo assoc|association/.test(d)) return 'hoa';
  if (/insur/.test(d) || c.includes('insurance')) return 'insurance';
  if (/property tax|tax collector|treasurer|municipal|township/.test(d)) return 'tax';
  if (/home ?depot|lowe'?s|hardware|plumb|electrician|roof|hvac|repair|handyman/.test(d)
      || c.startsWith('home_improvement')) return 'repairs';
  if (/lawn|landscap|cleaning|pest|snow|maintenance/.test(d)) return 'maintenance';
  if (/property manage|management|realty|property mgmt/.test(d)) return 'management';
  if (c.startsWith('rent_and_utilities') || /water|sewer|electric|utility|pseg|con ed|gas company/.test(d)) return 'utilities';
  if (/attorney|legal|accountant|cpa|bookkeep/.test(d)) return 'legal';
  return 'other';
}

// A rule matches if its pattern appears in the payee key or the raw description.
// Substring (not exact) so one rule survives bank-description noise, e.g. "valon"
// catches "VALON PAYMENT", "VALON MORTGAGE WEB PMT", etc.
const ruleHay = (t: FinanceTransaction) =>
  `${merchantKey(t)} ${(t.description ?? '').toLowerCase()} ${(t.merchantName ?? '').toLowerCase()}`;

export const matchingRules = (t: FinanceTransaction, rules: PropertyRule[]) => {
  const hay = ruleHay(t);
  return rules.filter((r) => r.merchantKey && hay.includes(r.merchantKey));
};

// Which property does this transaction belong to?
//   string    -> that property id
//   null      -> explicitly excluded (override says "not a property cost")
//   undefined -> unassigned; needs tagging
//
// When several properties share a payee (one servicer for 4 mortgages, one HOA
// for 3 condos), the rule whose expected amount is CLOSEST to the transaction
// wins. Closest-match rather than exact so it survives escrow/fee drift.
export function attribute(
  t: FinanceTransaction,
  rules: PropertyRule[],
  overrides: Map<string, Attribution>,
): { propertyId: string | null | undefined; category: CatKey; candidates?: string[] } {
  const o = overrides.get(t.id);
  if (o) return { propertyId: o.propertyId, category: (o.category as CatKey) || deriveCategory(t) };

  const matches = matchingRules(t, rules);
  if (matches.length === 0) return { propertyId: undefined, category: deriveCategory(t) };

  const cat = (r: PropertyRule) => (r.category as CatKey) || deriveCategory(t);
  if (matches.length === 1) return { propertyId: matches[0].propertyId, category: cat(matches[0]) };

  const withAmount = matches.filter((r) => r.amount != null);
  const pool = withAmount.length ? withAmount : matches;
  const dist = (r: PropertyRule) => (r.amount == null ? 0 : Math.abs(r.amount - t.amount));
  const min = Math.min(...pool.map(dist));
  const tied = pool.filter((r) => Math.abs(dist(r) - min) < 0.005);

  // If even the closest expected amount is far off, this is an older escrow era
  // (every historical payment would otherwise collapse onto one property).
  // Don't pretend to know which: treat them all as candidates and spread.
  const tolerance = Math.max(25, t.amount * 0.05);
  if (min > tolerance) {
    const candidates = matches.map((r) => r.propertyId).sort();
    return { propertyId: candidates[0], category: cat(matches[0]), candidates };
  }

  if (tied.length === 1) return { propertyId: tied[0].propertyId, category: cat(tied[0]) };
  // Genuinely indistinguishable (e.g. three identical $275 HOA bills, one per
  // condo). Report every candidate; resolveAmbiguous() spreads them 1:1.
  const candidates = tied.map((r) => r.propertyId).sort();
  return { propertyId: candidates[0], category: cat(tied[0]), candidates };
}

// Spread indistinguishable same-payee/same-day/same-amount transactions across
// their candidate properties so each gets exactly one — deterministic (sorted by
// transaction id) so the assignment is stable between renders.
export function resolveAmbiguous<T extends {
  txn: FinanceTransaction; propertyId: string | null | undefined; candidates?: string[];
}>(rows: T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    if (!r.candidates || r.candidates.length < 2) continue;
    // Grouped by candidate set + date only (NOT amount): four same-day mortgage
    // payments have four different amounts but still need one per property.
    const key = `${r.candidates.join(',')}|${r.txn.date}`;
    const arr = groups.get(key) ?? [];
    arr.push(r);
    groups.set(key, arr);
  }
  for (const arr of groups.values()) {
    arr.sort((a, b) => (a.txn.id < b.txn.id ? -1 : 1));
    arr.forEach((r, i) => { r.propertyId = r.candidates![i % r.candidates!.length]; });
  }
  return rows;
}

export interface PropertyStats {
  income: number;
  expenses: number;
  net: number;                     // cash flow (income − all expenses)
  byCategory: Map<CatKey, number>;
  operatingExpenses: number;
  noi: number;                     // income − operating expenses
  txns: FinanceTransaction[];
}

export function computeStats(rows: { txn: FinanceTransaction; category: CatKey }[]): PropertyStats {
  const byCategory = new Map<CatKey, number>();
  let income = 0, expenses = 0, operatingExpenses = 0;
  for (const { txn, category } of rows) {
    const amt = txn.amount;
    if (isRentIn(txn)) {
      income += amt;
      byCategory.set(category, (byCategory.get(category) ?? 0) + amt);
    } else if (isMoneyOut(txn)) {
      expenses += amt;
      if (isOperating(category)) operatingExpenses += amt;
      byCategory.set(category, (byCategory.get(category) ?? 0) + amt);
    } else if (txn.type === 'refund') {
      income += amt;
      byCategory.set('other_income', (byCategory.get('other_income') ?? 0) + amt);
    }
  }
  return {
    income, expenses, net: income - expenses,
    byCategory, operatingExpenses, noi: income - operatingExpenses,
    txns: rows.map((r) => r.txn),
  };
}

// Returns that need the manual figures. `months` is the length of the period
// being viewed, so we can annualize fairly (e.g. 3 months of data → ×4).
export function computeReturns(p: Property, s: PropertyStats, months: number, linkedBalance?: number | null) {
  const annual = months > 0 ? 12 / months : 0;
  // Escrow (property tax + insurance) is bundled inside the mortgage payment, so
  // it lands in the non-operating "mortgage" bucket. NOI must still carry it —
  // otherwise NOI and cap rate come out flattering and wrong.
  const escrowOperating = (p.mortgageEscrow ?? 0) * months;
  const annualNoi = (s.noi - escrowOperating) * annual;
  const annualCash = s.net * annual;
  const balance = linkedBalance ?? p.mortgageBalance ?? null;
  const equity = p.currentValue != null ? p.currentValue - (balance ?? 0) : null;
  const capRate = p.currentValue && p.currentValue > 0 ? annualNoi / p.currentValue : null;
  const invested = p.purchasePrice != null
    ? Math.max(0, p.purchasePrice - (p.mortgageOriginal ?? 0)) || p.purchasePrice
    : null;
  const cashOnCash = invested && invested > 0 ? annualCash / invested : null;
  const appreciation = p.currentValue != null && p.purchasePrice != null
    ? p.currentValue - p.purchasePrice : null;
  return { annualNoi, annualCash, equity, capRate, cashOnCash, balance, appreciation };
}

// Split a mortgage payment into principal / interest / escrow. Interest is
// derived from the CURRENT balance and rate, so the split self-corrects every
// month as the loan amortizes (no stale hand-entered figures).
//   interest  = balance × rate/12
//   principal = (payment − escrow) − interest
// Verified against the servicer's own breakdown to the cent.
export function computePaymentSplit(p: Property, liveBalance?: number | null) {
  const payment = p.mortgagePayment ?? 0;
  const escrow = p.mortgageEscrow ?? 0;
  const balance = liveBalance ?? p.mortgageBalance ?? null;
  const rate = p.mortgageRate ?? null;
  if (!payment || balance == null || rate == null) {
    return { payment, escrow, pi: Math.max(0, payment - escrow), interest: null as number | null, principal: null as number | null, balance };
  }
  const pi = Math.max(0, payment - escrow);
  const interest = (balance * (rate / 100)) / 12;
  const principal = Math.max(0, pi - interest);
  return { payment, escrow, pi, interest, principal, balance };
}

// Keep a hand-entered balance current without a Plaid loan connection: start
// from the recorded balance (as of mortgageBalanceDate) and apply the principal
// portion of every mortgage payment since. Each step recomputes interest from
// the running balance, so it mirrors real amortization.
//
// Returns the anchor unchanged when there's no "as of" date — amortizing from an
// unknown starting point would silently double-count years of payments.
export function amortizedBalance(p: Property, mortgagePayments: FinanceTransaction[]): number | null {
  const anchor = p.mortgageBalance;
  if (anchor == null) return null;
  const since = p.mortgageBalanceDate;
  if (!since || p.mortgageRate == null) return anchor;

  const escrow = p.mortgageEscrow ?? 0;
  const monthlyRate = p.mortgageRate / 100 / 12;
  const pays = mortgagePayments
    .filter((t) => t.date > since)
    .sort((a, b) => (a.date < b.date ? -1 : 1));

  let bal = anchor;
  for (const t of pays) {
    const interest = bal * monthlyRate;
    const principal = Math.max(0, (t.amount - escrow) - interest);
    bal = Math.max(0, bal - principal);
  }
  return bal;
}

// Rent is credited to the month it's *for*: money arriving in the last few days
// of a month counts toward the next month (gov't assistance often lands early).
export const ROLL_RENT_DAYS = 10;
export function rentMonth(t: FinanceTransaction): string {
  const d = new Date(`${t.date}T00:00:00`);
  if (!isRentIn(t)) return t.date.slice(0, 7);
  const dim = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const base = d.getDate() > dim - ROLL_RENT_DAYS ? new Date(d.getFullYear(), d.getMonth() + 1, 1) : d;
  return `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}`;
}
