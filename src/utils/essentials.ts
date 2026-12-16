import { FinanceTransaction } from '@/hooks/useFinanceData';

// Essential vs discretionary classification for personal living expenses.
//
// The point of the split is a single honest number: what you must cover every
// month no matter what. That feeds runway (cash / monthly nut), which is the
// figure worth acting on — a category pie can't tell you how long you'd last.
//
// Defaults come from Plaid's category so the panel is useful immediately,
// without tagging a few hundred payees first. Anything genuinely ambiguous
// defaults to DISCRETIONARY and is corrected per payee; see the note on
// over-classification below.

export type Essentiality = 'essential' | 'discretionary';

// Matched against Plaid's personal_finance_category (already lowercased with
// underscores, e.g. "rent_and_utilities_rent").
const ESSENTIAL_CATEGORY = [
  /^rent_and_utilities/,              // rent, gas/electric, water, sewage, internet, phone
  /^loan_payments/,                   // mortgage, car, student, personal (NOT card payments — see below)
  /^medical/,                         // doctors, pharmacy, dental
  /insurance/,                        // auto/home/health/life
  /^food_and_drink_groceries/,        // groceries, not restaurants
  /^transportation_(gas|public_transit|parking|tolls)/,
  /childcare|daycare|tuition|education/,
  /^government_and_non_profit_tax/,
];

// Description fallback for rows Plaid categorised poorly or not at all.
const ESSENTIAL_TEXT = /mortgage|rent payment|electric|water util|sewer|pseg|con ?ed|gas compan|internet|comcast|verizon|t-?mobile|at&t|spectrum|insurance|pharmacy|daycare|child ?care|tuition/i;

export function defaultEssentiality(t: FinanceTransaction): Essentiality {
  const c = (t.category ?? '').toLowerCase();
  const d = `${t.description ?? ''} ${t.merchantName ?? ''}`;
  if (ESSENTIAL_CATEGORY.some((re) => re.test(c))) return 'essential';
  if (ESSENTIAL_TEXT.test(d)) return 'essential';
  return 'discretionary';
}

// Overrides win over the default. Keyed by the same merchantKey the dashboard
// tags use, so one payee is one row regardless of reference numbers.
export function essentialityOf(
  t: FinanceTransaction,
  key: string,
  overrides: Map<string, Essentiality>,
): Essentiality {
  return overrides.get(key) ?? defaultEssentiality(t);
}

// Median, not mean: one annual insurance premium or a surprise medical bill
// would drag a mean badly, and the monthly nut needs to represent a TYPICAL
// month to be worth planning against.
export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
