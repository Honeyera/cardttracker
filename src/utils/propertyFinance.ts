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

// Every key here is STORED (property_rules.category, transaction_property.category),
// so the original 14 keep their exact spelling — renaming one would orphan every
// row already tagged with it. New subcategories are additive.
export type CatKey =
  | 'rent' | 'other_income'
  | 'mortgage' | 'tax' | 'insurance' | 'repairs' | 'maintenance' | 'hoa'
  | 'management' | 'utilities' | 'supplies' | 'legal' | 'capex' | 'other'
  // Repairs & Maintenance subtree
  | 'cleaning' | 'painting' | 'electrical' | 'plumbing' | 'hvac' | 'appliance'
  | 'roof' | 'doors_windows' | 'security_locks' | 'pest' | 'landscaping'
  | 'pool_spa' | 'snow' | 'permits' | 'labor' | 'consumables'
  // Non-operating
  | 'security_deposit' | 'transfers';

const RM = 'Repairs & Maintenance';

export const INCOME_CATEGORIES: { key: CatKey; label: string; group?: string }[] = [
  { key: 'rent', label: 'Rents' },
  { key: 'other_income', label: 'Other income' },
];
export const EXPENSE_CATEGORIES: { key: CatKey; label: string; group?: string }[] = [
  { key: 'mortgage', label: 'Mortgages & Loans' },
  { key: 'tax', label: 'Taxes' },
  { key: 'insurance', label: 'Insurance' },
  { key: 'hoa', label: 'HOA' },
  { key: 'management', label: 'Management Fees' },
  { key: 'legal', label: 'Legal & Professional' },
  { key: 'utilities', label: 'Utilities' },
  { key: 'maintenance', label: 'General Maintenance', group: RM },
  { key: 'cleaning', label: 'Cleaning & Janitorial', group: RM },
  { key: 'painting', label: 'Painting', group: RM },
  { key: 'electrical', label: 'Electrical Repairs', group: RM },
  { key: 'plumbing', label: 'Plumbing Repairs', group: RM },
  { key: 'hvac', label: 'HVAC Repairs', group: RM },
  { key: 'appliance', label: 'Appliance Repairs', group: RM },
  { key: 'roof', label: 'Roof Repairs', group: RM },
  { key: 'doors_windows', label: 'Door & Window Repairs', group: RM },
  { key: 'repairs', label: 'Other Repairs', group: RM },
  { key: 'security_locks', label: 'Security, Locks & Keys', group: RM },
  { key: 'pest', label: 'Pest', group: RM },
  { key: 'landscaping', label: 'Gardening & Landscaping', group: RM },
  { key: 'pool_spa', label: 'Pool & Spa', group: RM },
  { key: 'snow', label: 'Snow Removal', group: RM },
  { key: 'supplies', label: 'R&M Supplies', group: RM },
  { key: 'permits', label: 'R&M Permits & Inspections', group: RM },
  { key: 'labor', label: 'Labor', group: RM },
  { key: 'consumables', label: 'Linens, Soaps & Consumables', group: RM },
  { key: 'capex', label: 'Capital Expenses' },
  { key: 'security_deposit', label: 'Security Deposits' },
  { key: 'transfers', label: 'Transfers' },
  { key: 'other', label: 'Admin & Other' },
];
export const ALL_CATEGORIES = [...INCOME_CATEGORIES, ...EXPENSE_CATEGORIES];
export const catLabel = (k: string | null | undefined) =>
  ALL_CATEGORIES.find((c) => c.key === k)?.label ?? 'Other';

// NOI convention: operating expenses exclude debt service and capital spend.
// Security deposits are held money, not income or expense, and a transfer is the
// owner moving their own cash — neither belongs in NOI.
const NON_OPERATING = new Set<CatKey>(['mortgage', 'capex', 'security_deposit', 'transfers']);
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
  // Specific trades before the generic "repairs" catch-all, so a plumber lands
  // in Plumbing rather than Other Repairs.
  if (/plumb|rooter|drain|septic/.test(d)) return 'plumbing';
  if (/electric(ian|al)/.test(d)) return 'electrical';
  if (/hvac|furnace|air ?condition|heating|a\/c\b/.test(d)) return 'hvac';
  if (/roof|gutter/.test(d)) return 'roof';
  if (/appliance|whirlpool|ge appliance|dishwasher|refrigerat/.test(d)) return 'appliance';
  if (/paint/.test(d)) return 'painting';
  if (/window|door|glass/.test(d)) return 'doors_windows';
  if (/lock|locksmith|\bkeys?\b|alarm|camera/.test(d)) return 'security_locks';
  if (/pest|exterminat|termite|rodent/.test(d)) return 'pest';
  if (/lawn|landscap|garden|tree|mulch/.test(d)) return 'landscaping';
  if (/snow|plow/.test(d)) return 'snow';
  if (/pool|spa\b/.test(d)) return 'pool_spa';
  if (/permit|inspect/.test(d)) return 'permits';
  if (/clean|janitor|maid/.test(d)) return 'cleaning';
  if (/home ?depot|lowe'?s|hardware|repair|handyman/.test(d)
      || c.startsWith('home_improvement')) return 'repairs';
  if (/maintenance/.test(d)) return 'maintenance';
  if (/deposit/.test(d) && /security/.test(d)) return 'security_deposit';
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

// Per-payment interest / principal / escrow split, for every mortgage payment —
// not just the current one. Walks the amortisation out from the recorded balance
// anchor in BOTH directions, because most payments predate the anchor.
//
// Forward is the obvious direction. Backward needs algebra: a payment's
// principal depends on the balance BEFORE it, which is what we're solving for.
//   principal = payment - escrow - before*r   and   after = before - principal
//   => before = (after + payment - escrow) / (1 + r)
//
// Returns a Map keyed by transaction id. Falls back to escrow-only (interest and
// principal unknown) when the loan has no rate or balance recorded.
export function paymentSplits(
  p: Property,
  mortgagePayments: FinanceTransaction[],
): Map<string, { interest: number; principal: number; escrow: number }> {
  const out = new Map<string, { interest: number; principal: number; escrow: number }>();
  const escrow = p.mortgageEscrow ?? 0;
  const anchor = p.mortgageBalance;
  const anchorDate = p.mortgageBalanceDate;

  if (anchor == null || p.mortgageRate == null || !anchorDate) {
    for (const t of mortgagePayments) {
      out.set(t.id, { interest: 0, principal: Math.max(0, t.amount - escrow), escrow });
    }
    return out;
  }

  const r = p.mortgageRate / 100 / 12;
  const sorted = [...mortgagePayments].sort((a, b) => (a.date < b.date ? -1 : 1));
  const after = sorted.filter((t) => t.date > anchorDate);
  const before = sorted.filter((t) => t.date <= anchorDate).reverse(); // newest first

  let bal = anchor;
  for (const t of after) {
    const interest = bal * r;
    const principal = Math.max(0, (t.amount - escrow) - interest);
    out.set(t.id, { interest, principal, escrow });
    bal = Math.max(0, bal - principal);
  }

  bal = anchor;
  for (const t of before) {
    const balBefore = (bal + t.amount - escrow) / (1 + r);
    const interest = balBefore * r;
    const principal = Math.max(0, (t.amount - escrow) - interest);
    out.set(t.id, { interest, principal, escrow });
    bal = balBefore;
  }
  return out;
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
