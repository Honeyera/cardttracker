import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { ComposedChart, Bar, Line, ReferenceLine, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { useTheme } from 'next-themes';
import {
  Home, ArrowLeft, Plus, Download, Loader2, Pencil, Trash2, AlertTriangle,
  CheckCircle2, TrendingUp, Wallet, Users, Building2, Inbox,
  PiggyBank, Receipt, Clock, CircleDollarSign, Landmark, FileText,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/AuthContext';
import { useFinanceData, FinanceTransaction } from '@/hooks/useFinanceData';
import { usePropertyData, Property, Tenant } from '@/hooks/usePropertyData';
import {
  merchantKey, attribute, matchingRules, resolveAmbiguous, computeStats, computeReturns, computePaymentSplit, amortizedBalance, rentMonth,
  isRentIn, isCostOut, isMoneyOut, catLabel, EXPENSE_CATEGORIES, INCOME_CATEGORIES, ALL_CATEGORIES, CatKey,
} from '@/utils/propertyFinance';
import { Button } from '@/components/ui/button';
import TaxReports from '@/components/TaxReports';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';

const fmt = (n: number, cents = false) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
const pct = (n: number | null) => (n == null ? '—' : `${(n * 100).toFixed(1)}%`);
// LOCAL time, never toISOString(): at 10pm on Nov 30 in US Eastern, UTC is
// already Dec 1, so toISOString() would put the rent roll a month ahead of the
// "November 2026" heading beside it — rent looks unpaid for a whole month.
// rentMonth() in propertyFinance is local too; these must agree.
const curMonth = () => format(new Date(), 'yyyy-MM');
const isoDaysAgo = (d: number) => format(new Date(Date.now() - d * 86400000), 'yyyy-MM-dd');

type Period = 'month' | '90d' | 'ytd' | 'all';

// Expense groups for the cash-flow chart. Fixed hue order from the validated
// categorical palette (light / dark steps), never cycled.
const INCOME_COLOR = { light: '#1baf7a', dark: '#199e70' };
const CHART_GROUPS: { key: string; label: string; cats: CatKey[]; light: string; dark: string }[] = [
  { key: 'gMortgage', label: 'Mortgages & loans',   cats: ['mortgage'],                        light: '#2a78d6', dark: '#3987e5' },
  { key: 'gHoa',      label: 'HOA',                 cats: ['hoa'],                             light: '#6250d6', dark: '#9085e9' },
  // Every R&M subcategory charts as one band — 18 separate slices would be
  // unreadable, and the per-category detail is already in "Where the money goes".
  { key: 'gRepairs',  label: 'Repairs & maint.',    light: '#e34948', dark: '#e66767',
    cats: ['repairs', 'maintenance', 'capex', 'cleaning', 'painting', 'electrical', 'plumbing',
           'hvac', 'appliance', 'roof', 'doors_windows', 'security_locks', 'pest', 'landscaping',
           'pool_spa', 'snow', 'supplies', 'permits', 'labor', 'consumables'] },
  { key: 'gTaxIns',   label: 'Taxes & insurance',   cats: ['tax', 'insurance'],                light: '#e87ba4', dark: '#d55181' },
  { key: 'gMgmt',     label: 'Management & legal',  cats: ['management', 'legal'],             light: '#eb6834', dark: '#d95926' },
  { key: 'gOther',    label: 'Admin & other',       light: '#eda100', dark: '#c98500',
    cats: ['utilities', 'other', 'security_deposit', 'transfers'] },
];
// Per-property identity colour, validated against both surfaces with the dataviz
// validator (light band L .43-.77, dark .48-.67; worst adjacent CVD dE 17.3).
// Colour follows the PROPERTY, never its position in a filtered list: the hue is
// keyed to a stable sort of ALL property ids, so hiding a sold unit never
// repaints the survivors. Past 4 we go neutral rather than cycling hues.
const PROPERTY_HUES = [
  { light: '#2a78d6', dark: '#3987e5' },
  { light: '#1baf7a', dark: '#1aa875' },
  { light: '#6250d6', dark: '#9085e9' },
  { light: '#eda100', dark: '#b8840e' },
];
const NEUTRAL_HUE = { light: '#8a8f98', dark: '#9aa0aa' };

const groupFor = (c: CatKey) => (CHART_GROUPS.find((g) => g.cats.includes(c)) ?? CHART_GROUPS[CHART_GROUPS.length - 1]).key;

export default function Properties() {
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const { transactions, accounts, loading: finLoading } = useFinanceData();
  const pd = usePropertyData();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';
  // Safe to default to the current month now that cap rate / cash-on-cash are
  // computed over trailing COMPLETE months rather than the selected period —
  // early in a month In/Out read low, but the returns no longer go negative.
  const [period, setPeriod] = useState<Period>('month');
  const [propFilter, setPropFilter] = useState<string>('all');
  const [taxOpen, setTaxOpen] = useState(false);
  const [editing, setEditing] = useState<Property | 'new' | null>(null);
  const [detail, setDetail] = useState<Property | null>(null);
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null); // YYYY-MM from the trend chart

  const isOwner = useMemo(() => !!user && accounts.some((a) => a.userId === user.id), [user, accounts]);

  // Same as the dashboard: send signed-out visitors to the login page.
  useEffect(() => { if (!authLoading && !user) navigate('/auth'); }, [authLoading, user, navigate]);

  // The TD property account is the main hub; anything explicitly ruled/overridden
  // to a property is pulled in too (e.g. a repair paid on a credit card).
  const propertyAccountIds = useMemo(
    () => new Set(accounts.filter((a) => a.lastFour === '5097').map((a) => a.id)),
    [accounts],
  );

  const periodFrom = period === '90d' ? isoDaysAgo(90)
    : period === 'ytd' ? `${new Date().getFullYear()}-01-01` : '';
  const months = period === 'month' ? 1 : period === '90d' ? 3
    : period === 'ytd' ? Math.max(1, new Date().getMonth() + 1) : 12;

  // Every transaction that could belong to a property, with its resolved
  // property + category.
  const attributed = useMemo(() => {
    const rows = transactions
      .filter((t) => (t.accountId && propertyAccountIds.has(t.accountId))
        || matchingRules(t, pd.rules).length > 0 || pd.overrides.has(t.id))
      .filter((t) => isRentIn(t) || isMoneyOut(t) || t.type === 'refund')
      .map((t) => ({ txn: t, ...attribute(t, pd.rules, pd.overrides) }));
    // Spread identical same-day bills (e.g. 3× $275 HOA) one per condo.
    return resolveAmbiguous(rows);
  }, [transactions, propertyAccountIds, pd.rules, pd.overrides]);

  // The property filter is applied in exactly ONE place; everything downstream
  // (period stats, rent roll, cards, trend chart) derives from `forProperty`,
  // so a filtered view can't disagree with itself.
  const visibleProperties = useMemo(
    () => (propFilter === 'all' ? pd.properties : pd.properties.filter((p) => p.id === propFilter)),
    [pd.properties, propFilter],
  );
  const forProperty = useMemo(
    () => (propFilter === 'all' ? attributed : attributed.filter((a) => a.propertyId === propFilter)),
    [attributed, propFilter],
  );

  const inPeriod = (t: FinanceTransaction) =>
    period === 'month' ? rentMonth(t) === curMonth() : (!periodFrom || t.date >= periodFrom);

  const scoped = useMemo(() => forProperty.filter((a) => inPeriod(a.txn)), [forProperty, period, periodFrom]);

  const byProperty = useMemo(() => {
    const m = new Map<string, { txn: FinanceTransaction; category: CatKey }[]>();
    for (const a of scoped) {
      if (typeof a.propertyId !== 'string') continue;
      const arr = m.get(a.propertyId) ?? [];
      arr.push({ txn: a.txn, category: a.category });
      m.set(a.propertyId, arr);
    }
    return m;
  }, [scoped]);

  // Same substring test the rules use, so an ignored payee keeps matching when
  // the bank appends a reference number.
  const isIgnoredPayee = useMemo(() => {
    const keys = pd.ignoredPayees;
    return (t: FinanceTransaction) => {
      if (!keys.length) return false;
      const hay = `${merchantKey(t)} ${(t.description ?? '').toLowerCase()} ${(t.merchantName ?? '').toLowerCase()}`;
      return keys.some((k) => hay.includes(k));
    };
  }, [pd.ignoredPayees]);

  const unassigned = useMemo(
    () => scoped.filter((a) => a.propertyId === undefined && !isIgnoredPayee(a.txn))
      .sort((x, y) => (x.txn.date < y.txn.date ? 1 : -1)),
    [scoped, isIgnoredPayee],
  );

  const portfolio = useMemo(
    () => computeStats(scoped.filter((a) => typeof a.propertyId === 'string').map((a) => ({ txn: a.txn, category: a.category }))),
    [scoped],
  );

  // Linked mortgage balances (from the synced loan accounts).
  const linkedBalance = (p: Property): number | null => {
    if (!p.mortgageAccountId) return null;
    const a = accounts.find((x) => x.id === p.mortgageAccountId);
    return a ? Math.abs(a.currentBalance) : null;
  };

  // Effective balance: a linked Plaid loan wins; otherwise amortize the recorded
  // balance forward using the mortgage payments actually seen in TD.
  const effectiveBalance = useMemo(() => {
    const m = new Map<string, number | null>();
    for (const p of pd.properties) {
      const linked = linkedBalance(p);
      if (linked != null) { m.set(p.id, linked); continue; }
      const pays = attributed
        .filter((a) => a.propertyId === p.id && a.category === 'mortgage' && isCostOut(a.txn))
        .map((a) => a.txn);
      m.set(p.id, amortizedBalance(p, pays));
    }
    return m;
  }, [pd.properties, accounts, attributed]);
  const balanceOf = (p: Property) => effectiveBalance.get(p.id) ?? p.mortgageBalance ?? null;

  const totals = useMemo(() => {
    let value = 0, debt = 0, expected = 0;
    for (const p of visibleProperties) {
      if (p.status === 'sold') continue;
      value += p.currentValue ?? 0;
      debt += balanceOf(p) ?? 0;
      expected += p.targetRent ?? 0;
    }
    return { value, debt, equity: value - debt, expected };
  }, [visibleProperties, accounts]);

  // Portfolio-wide mortgage split — cash flow alone hides the equity you build.
  const portfolioSplit = useMemo(() => {
    let principal = 0, interest = 0, escrow = 0;
    for (const p of visibleProperties) {
      if (p.status === 'sold') continue;
      const s = computePaymentSplit(p, balanceOf(p));
      principal += s.principal ?? 0; interest += s.interest ?? 0; escrow += s.escrow ?? 0;
    }
    return { principal, interest, escrow };
  }, [visibleProperties, accounts]);

  // Cap rate / cash-on-cash are ANNUAL measures. Deriving them from whatever
  // period is selected gives nonsense (a -2% cap rate on the 1st of the month,
  // because no rent has landed but escrow still counts). Always base them on the
  // trailing COMPLETE months instead, independent of the period chips.
  const returnsByProperty = useMemo(() => {
    const cur = curMonth();
    const from = new Date();
    from.setMonth(from.getMonth() - 12);
    const fromKey = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, '0')}`;
    const m = new Map<string, ReturnType<typeof computeReturns> | null>();
    for (const p of pd.properties) {
      const rows = attributed
        .filter((a) => a.propertyId === p.id && rentMonth(a.txn) >= fromKey && rentMonth(a.txn) < cur)
        .map((a) => ({ txn: a.txn, category: a.category }));
      if (!rows.length) { m.set(p.id, null); continue; }
      const months = new Set(rows.map((r) => rentMonth(r.txn))).size || 1;
      m.set(p.id, computeReturns(p, computeStats(rows), months, balanceOf(p)));
    }
    return m;
  }, [pd.properties, attributed, effectiveBalance]);

  // Stable id -> hue lookup. Sorting ALL ids (not the filtered/rendered list)
  // is what keeps a property's colour fixed when the list changes.
  const hueOf = useMemo(() => {
    const order = pd.properties.map((p) => p.id).sort();
    return (id: string) => {
      const i = order.indexOf(id);
      const h = i >= 0 && i < PROPERTY_HUES.length ? PROPERTY_HUES[i] : NEUTRAL_HUE;
      return isDark ? h.dark : h.light;
    };
  }, [pd.properties, isDark]);

  // Rent roll for the current calendar month.
  const rentRoll = useMemo(() => {
    const month = curMonth();
    return visibleProperties.filter((p) => p.status !== 'sold').map((p) => {
      const activeTenants = pd.tenants.filter((t) => t.propertyId === p.id && t.isActive);
      const expected = p.targetRent ?? activeTenants.reduce((s, t) => s + (t.monthlyRent ?? 0), 0);
      const received = attributed
        .filter((a) => a.propertyId === p.id && isRentIn(a.txn) && rentMonth(a.txn) === month)
        .reduce((s, a) => s + a.txn.amount, 0);
      const today = new Date().getDate();
      const due = p.rentDueDay ?? 1;
      const status: 'paid' | 'partial' | 'late' | 'due' =
        expected > 0 && received >= expected - 1 ? 'paid'
          : received > 0 ? 'partial'
            : today > due ? 'late' : 'due';
      return { property: p, expected, received, status, tenants: activeTenants };
    });
  }, [visibleProperties, pd.tenants, attributed]);

  // Net cash flow by month: income positive, each expense group negative so the
  // bars diverge around zero, plus the net line on top.
  const trend = useMemo(() => {
    const blank = () => Object.fromEntries(CHART_GROUPS.map((g) => [g.key, 0])) as Record<string, number>;
    const m = new Map<string, any>();
    const now = new Date();
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      m.set(k, { key: k, month: format(d, 'MMM yy'), income: 0, net: 0, ...blank() });
    }
    for (const a of forProperty) {
      if (typeof a.propertyId !== 'string') continue;
      const row = m.get(rentMonth(a.txn));
      if (!row) continue;
      if (isRentIn(a.txn) || a.txn.type === 'refund') { row.income += a.txn.amount; row.net += a.txn.amount; }
      else if (isMoneyOut(a.txn)) { row[groupFor(a.category)] -= a.txn.amount; row.net -= a.txn.amount; }
    }
    return [...m.values()].map((r) => {
      const o: any = { key: r.key, month: r.month, income: Math.round(r.income), net: Math.round(r.net) };
      for (const g of CHART_GROUPS) o[g.key] = Math.round(r[g.key]);
      return o;
    });
  }, [forProperty]);

  // Headline numbers: the last COMPLETE month, and the average across complete
  // months (the current month is partial, so including it would mislead).
  const trendStats = useMemo(() => {
    const complete = trend.filter((r) => r.key !== curMonth());
    const avg = complete.length ? complete.reduce((s2, r) => s2 + r.net, 0) / complete.length : 0;
    return { last: complete.length ? complete[complete.length - 1] : null, avg };
  }, [trend]);

  const propertyName = (id: string | null | undefined) =>
    pd.properties.find((p) => p.id === id)?.name ?? '—';

  const monthRows = useMemo(() => {
    if (!selectedMonth) return [];
    return attributed
      .filter((a) => typeof a.propertyId === 'string' && rentMonth(a.txn) === selectedMonth)
      .sort((x, y) => (x.txn.date < y.txn.date ? 1 : -1));
  }, [attributed, selectedMonth]);

  const monthTotals = useMemo(() => {
    let income = 0, expenses = 0;
    for (const a of monthRows) {
      if (isRentIn(a.txn) || a.txn.type === 'refund') income += a.txn.amount;
      else if (isMoneyOut(a.txn)) expenses += a.txn.amount;
    }
    return { income, expenses };
  }, [monthRows]);

  const exportCsv = () => {
    const rows = [['Date', 'Property', 'Category', 'Description', 'In', 'Out']];
    const nameOf = (id: string) => pd.properties.find((p) => p.id === id)?.name ?? '';
    for (const a of scoped) {
      if (typeof a.propertyId !== 'string') continue;
      const money = isRentIn(a.txn) || a.txn.type === 'refund';
      rows.push([
        a.txn.date, nameOf(a.propertyId), catLabel(a.category),
        (a.txn.description ?? '').replace(/"/g, "'"),
        money ? a.txn.amount.toFixed(2) : '',
        money ? '' : a.txn.amount.toFixed(2),
      ]);
    }
    const csv = rows.map((r) => r.map((c) => `"${c}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `properties-${period}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('Exported.');
  };

  if (authLoading || !user) {
    return <div className="min-h-screen bg-background flex items-center justify-center"><Loader2 className="w-8 h-8 animate-spin text-primary" /></div>;
  }
  if (!finLoading && !isOwner) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-muted-foreground">Properties are only available to the account owner.</p>
        <Button variant="outline" onClick={() => navigate('/')}>Back to dashboard</Button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="bg-card border-b border-border sticky top-0 z-10 pt-safe">
        <div className="max-w-6xl mx-auto px-4 py-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <Button size="sm" variant="ghost" className="px-2 shrink-0" onClick={() => navigate('/')} aria-label="Back">
              <ArrowLeft className="w-4 h-4" />
            </Button>
            <div className="w-10 h-10 rounded-xl bg-primary flex items-center justify-center shrink-0">
              <Home className="w-5 h-5 text-primary-foreground" />
            </div>
            <h1 className="text-base sm:text-xl font-bold truncate">Investment Properties</h1>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button size="sm" variant="outline" onClick={() => setTaxOpen(true)} title="Tax reports">
              <FileText className="w-4 h-4 sm:mr-1" /><span className="hidden sm:inline">Taxes</span>
            </Button>
            <Button size="sm" variant="outline" onClick={exportCsv} title="Export CSV">
              <Download className="w-4 h-4" />
            </Button>
            <Button size="sm" onClick={() => setEditing('new')}>
              <Plus className="w-4 h-4 sm:mr-1" /><span className="hidden sm:inline">Add property</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-6 space-y-6 pb-safe">
        {pd.rulesError && (
          <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-4">
            <p className="text-sm font-semibold text-destructive">Couldn't load the payee rules — nothing can be attributed.</p>
            <p className="text-xs text-muted-foreground mt-1 font-mono break-all">{pd.rulesError}</p>
            <p className="text-xs text-muted-foreground mt-2">
              If that mentions a missing column, the API's schema cache is stale — run
              <code className="mx-1">notify pgrst, 'reload schema';</code> in the Supabase SQL editor and refresh.
            </p>
          </div>
        )}

        {!pd.loading && pd.rules.length === 0 && pd.properties.length > 0 && !pd.rulesError && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4">
            <p className="text-sm font-semibold">No payee rules reached the app.</p>
            <p className="text-xs text-muted-foreground mt-1">
              The rules exist in the database but RLS is hiding them, so nothing can be
              attributed and every total reads $0. Run <code>docs/fix-property-owner.sql</code> in
              the Supabase SQL editor, then refresh.
            </p>
          </div>
        )}

        {/* Properties load before the ~2k transactions do, and an empty list is
            indistinguishable from "still loading" — without this guard the
            "Add your first property" empty state flashed on every visit. */}
        {pd.loading || finLoading ? (
          <LoadingSkeleton />
        ) : pd.properties.length === 0 ? (
          <EmptyState onAdd={() => setEditing('new')} />
        ) : (
          <>
            {/* Period */}
            <div className="flex items-center justify-between flex-wrap gap-3">
              <Select value={propFilter} onValueChange={setPropFilter}>
                <SelectTrigger className="h-9 w-[220px] text-sm font-medium">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    All properties ({pd.properties.filter((p) => p.status !== 'sold').length})
                  </SelectItem>
                  {pd.properties.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      <span className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: hueOf(p.id) }} />
                        {p.name}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="w-full sm:w-auto overflow-x-auto no-scrollbar">
                <div className="inline-flex items-center gap-1 rounded-xl bg-muted p-1 w-max">
                  {(['month', '90d', 'ytd', 'all'] as Period[]).map((p) => (
                    <button key={p} type="button" onClick={() => setPeriod(p)}
                      className={cn('px-3.5 h-8 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0',
                        period === p ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                      {p === 'month' ? 'This Month' : p === '90d' ? '90d' : p === 'ytd' ? 'YTD' : 'All'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Equity hero. Pulled out of the KPI grid because it's the one
                number that isn't period-dependent — and giving it its own band
                keeps the grid below to three comparable, same-period figures. */}
            <div className="relative overflow-hidden rounded-2xl p-5 sm:p-6 shadow-sm text-white
              bg-[linear-gradient(135deg,hsl(var(--card-gradient-1)),hsl(var(--card-gradient-4))_55%,hsl(var(--card-gradient-3)))]">
              <div className="absolute -right-10 -top-14 w-56 h-56 rounded-full bg-white/10 pointer-events-none" />
              <div className="absolute -right-24 top-16 w-56 h-56 rounded-full bg-white/5 pointer-events-none" />
              <div className="relative flex flex-wrap items-end justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-xs uppercase tracking-wide text-white/70">Total equity</p>
                  <p className="text-3xl sm:text-4xl font-bold tabular-nums mt-1">{fmt(totals.equity)}</p>
                  <p className="text-xs text-white/70 mt-1">
                    {fmt(totals.value)} value − {fmt(totals.debt)} debt
                  </p>
                </div>
                <div className="flex gap-5 sm:gap-7 shrink-0">
                  <div>
                    <p className="text-[11px] uppercase tracking-wide text-white/70">Market value</p>
                    <p className="text-lg font-semibold tabular-nums">{fmt(totals.value)}</p>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase tracking-wide text-white/70">Debt</p>
                    <p className="text-lg font-semibold tabular-nums">{fmt(totals.debt)}</p>
                  </div>
                </div>
              </div>
              {totals.value > 0 && (
                <div className="relative mt-4">
                  <div className="h-2 rounded-full bg-white/20 overflow-hidden">
                    <div className="h-full rounded-full bg-white/90 transition-all"
                      style={{ width: `${Math.max(0, Math.min(100, (totals.equity / totals.value) * 100))}%` }} />
                  </div>
                  <p className="text-[11px] text-white/70 mt-1.5">
                    {Math.round((totals.equity / totals.value) * 100)}% of market value owned outright
                  </p>
                </div>
              )}
            </div>

            {/* Portfolio KPIs — all three share the selected period */}
            <div className="grid gap-3 grid-cols-1 sm:grid-cols-3">
              <Stat label="Rent collected" value={fmt(portfolio.income)} tone="success" icon={PiggyBank}
                sub={period === 'month' ? `of ${fmt(totals.expected)} expected` : undefined} />
              <Stat label="Expenses" value={fmt(portfolio.expenses)} tone="warning" icon={Receipt} />
              <Stat label="Net cash flow" value={fmt(portfolio.net)} icon={CircleDollarSign}
                tone={portfolio.net >= 0 ? 'success' : 'danger'} />
            </div>

            {/* The part cash flow hides: principal paydown is wealth, not cost. */}
            {portfolioSplit.principal > 0 && (
              <div className="grid gap-3 grid-cols-3">
                <Stat label="Equity building / mo" value={fmt(portfolioSplit.principal)} tone="success" icon={TrendingUp} sub="principal paid down" />
                <Stat label="Interest / mo" value={fmt(portfolioSplit.interest)} icon={Landmark} sub="tax deductible" />
                <Stat label="Escrow / mo" value={fmt(portfolioSplit.escrow)} icon={Building2} sub="taxes + insurance" />
              </div>
            )}

            {/* Rent roll */}
            {/* Heading derives from curMonth() so it can never label a different
                month than the one the figures were computed for. */}
            <Section title="Rent roll" icon={Wallet} tone="success" subtitle={format(parseISO(`${curMonth()}-01`), 'MMMM yyyy')}>
              <div className="space-y-2">
                {rentRoll.map(({ property, expected, received, status, tenants }) => {
                  const hue = hueOf(property.id);
                  const pct = expected > 0 ? Math.max(0, Math.min(100, (received / expected) * 100)) : 0;
                  return (
                    <div key={property.id}
                      className="relative overflow-hidden rounded-xl border border-border p-3 pl-4 transition-colors hover:bg-muted/40">
                      {/* The property's identity colour, same hue it wears everywhere else */}
                      <span className="absolute left-0 top-0 bottom-0 w-1.5" style={{ background: hue }} />
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-medium truncate">{property.name}</p>
                          <p className="text-xs text-muted-foreground truncate">
                            {tenants.length ? tenants.map((t) => t.name).join(', ') : 'No active tenant'}
                            {property.rentDueDay ? ` · due day ${property.rentDueDay}` : ''}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="font-semibold tabular-nums">
                            {fmt(received)} <span className="text-muted-foreground font-normal">/ {fmt(expected)}</span>
                          </p>
                          <RentBadge status={status} />
                        </div>
                      </div>
                      {expected > 0 && (
                        <div className="mt-2.5 h-1.5 rounded-full bg-muted overflow-hidden">
                          <div className="h-full rounded-full transition-all"
                            style={{ width: `${pct}%`, background: hue }} />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </Section>

            {/* Per-property cards */}
            <div className="grid gap-4 lg:grid-cols-2">
              {visibleProperties.map((p) => (
                <PropertyCard key={p.id} property={p} hue={hueOf(p.id)} rows={byProperty.get(p.id) ?? []}
                  months={months} balance={balanceOf(p)} returns={returnsByProperty.get(p.id) ?? null}
                  onOpen={() => setDetail(p)} onEdit={() => setEditing(p)} />
              ))}
            </div>

            {/* Expense breakdown */}
            <Section title="Where the money goes" icon={Building2} tone="warning" subtitle="All properties, this period">
              <CategoryBars stats={portfolio} isDark={isDark} />
            </Section>

            {/* Trend */}
            <Section title="Net cash flow by month" icon={TrendingUp} tone="accent"
              subtitle="Last 12 months · click a month for its transactions">
              <div className="flex items-end gap-8 mb-3">
                <div>
                  <p className="text-2xl font-bold tabular-nums">
                    {trendStats.last ? fmt(trendStats.last.net) : '—'}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {trendStats.last ? trendStats.last.month : 'Last month'}
                  </p>
                </div>
                <div>
                  <p className="text-2xl font-bold tabular-nums">{fmt(trendStats.avg)}</p>
                  <p className="text-xs text-muted-foreground">Monthly average</p>
                </div>
              </div>
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={trend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                    stackOffset="sign"
                    style={{ cursor: 'pointer' }}
                    onClick={(state: any) => {
                      const k = state?.activePayload?.[0]?.payload?.key;
                      if (k) setSelectedMonth((cur) => (cur === k ? null : k));
                    }}>
                    <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeOpacity={0.6} />
                    <XAxis dataKey="month" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }}
                      axisLine={false} tickLine={false} minTickGap={4} />
                    <YAxis tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false}
                      width={58} tickFormatter={(v) => `$${Math.round(Number(v) / 1000)}k`} />
                    <Tooltip content={<CashFlowTooltip />} cursor={{ fill: 'hsl(var(--muted))', fillOpacity: 0.4 }} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" strokeOpacity={0.5} />
                    <Bar dataKey="income" name="Income" stackId="cf" fill={isDark ? INCOME_COLOR.dark : INCOME_COLOR.light} />
                    {CHART_GROUPS.map((g) => (
                      <Bar key={g.key} dataKey={g.key} name={g.label} stackId="cf" fill={isDark ? g.dark : g.light} />
                    ))}
                    <Line type="monotone" dataKey="net" name="Net cash flow" stroke="hsl(var(--foreground))"
                      strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>

              {selectedMonth && (
                <div className="mt-4 border-t border-border pt-4">
                  <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
                    <p className="text-sm font-semibold">
                      {format(parseISO(`${selectedMonth}-01`), 'MMMM yyyy')}
                      <span className="text-muted-foreground font-normal">
                        {' · '}{monthRows.length} transaction{monthRows.length === 1 ? '' : 's'}
                      </span>
                    </p>
                    <div className="flex items-center gap-3">
                      <span className="text-sm font-semibold tabular-nums text-success">+{fmt(monthTotals.income)}</span>
                      <span className="text-sm font-semibold tabular-nums">−{fmt(monthTotals.expenses)}</span>
                      <span className={cn('text-sm font-bold tabular-nums',
                        monthTotals.income - monthTotals.expenses >= 0 ? 'text-success' : 'text-destructive')}>
                        = {fmt(monthTotals.income - monthTotals.expenses)}
                      </span>
                      <button type="button" className="text-xs text-primary hover:underline"
                        onClick={() => setSelectedMonth(null)}>Clear</button>
                    </div>
                  </div>
                  {monthRows.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-2">No property transactions that month.</p>
                  ) : (
                    <div className="max-h-96 overflow-y-auto overflow-x-hidden -mx-1 px-1 divide-y divide-border/60">
                      {monthRows.map(({ txn, category, propertyId }) => {
                        const inflow = isRentIn(txn) || txn.type === 'refund';
                        return (
                          <div key={txn.id} className="flex items-center justify-between gap-3 py-2">
                            <div className="min-w-0">
                              <p className="text-sm truncate">{txn.description || txn.merchantName}</p>
                              <p className="text-xs text-muted-foreground truncate">
                                {format(parseISO(txn.date), 'MMM d')} · {propertyName(propertyId)} · {catLabel(category)}
                              </p>
                            </div>
                            <span className={cn('text-sm font-semibold tabular-nums shrink-0',
                              inflow ? 'text-success' : 'text-foreground')}>
                              {inflow ? '+' : '−'}{fmt(txn.amount, true)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </Section>
          </>
        )}

        {/* Unassigned inbox — the tagging workflow. Hidden when filtered to one
            property: these transactions belong to NO property yet, so under a
            filter the list is always empty and would read "all caught up". */}
        {pd.properties.length > 0 && propFilter === 'all' && (
          <Section title="Needs a property" icon={Inbox} tone="primary"
            subtitle={`${pd.rules.length} payee rules active · ${unassigned.length
              ? `${unassigned.length} to assign — tagging a payee applies to all its transactions`
              : 'all caught up'}`}>
            {unassigned.length === 0 ? (
              <p className="text-sm text-muted-foreground flex items-center gap-2 py-2">
                <CheckCircle2 className="w-4 h-4 text-success" /> Every transaction in this period is assigned.
              </p>
            ) : (
              <div className="space-y-2 max-h-96 overflow-y-auto overflow-x-hidden -mx-1 px-1">
                {unassigned.slice(0, 60).map((a) => (
                  <AssignRow key={a.txn.id} txn={a.txn} category={a.category} properties={pd.properties}
                    onAssign={(propertyId, category, all) => {
                      if (all) pd.setRule(merchantKey(a.txn), propertyId, category);
                      else pd.setOverride(a.txn.id, propertyId, category);
                    }}
                    onIgnore={() => pd.setOverride(a.txn.id, null, null)}
                    onIgnorePayee={async () => {
                      const key = merchantKey(a.txn);
                      await pd.ignorePayee(key);
                      toast.success(`Ignoring "${key}"`, { description: 'Hidden from this inbox, including future transactions.' });
                    }} />
                ))}
                {unassigned.length > 60 && (
                  <p className="text-xs text-muted-foreground text-center py-2">
                    Showing 60 of {unassigned.length}. Assign or ignore some to see the rest.
                  </p>
                )}
              </div>
            )}

            {/* Collapsed by default: this grows one chip per ignored payee and
                is only needed when undoing one, so it shouldn't own the bottom
                of the page. */}
            {pd.ignoredPayees.length > 0 && (
              <details className="mt-4 pt-3 border-t border-border group">
                <summary className="text-xs text-muted-foreground cursor-pointer list-none select-none hover:text-foreground transition-colors">
                  <span className="inline-block transition-transform group-open:rotate-90">›</span>{' '}
                  {pd.ignoredPayees.length} ignored {pd.ignoredPayees.length === 1 ? 'payee' : 'payees'}
                </summary>
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {pd.ignoredPayees.map((k) => (
                    <button key={k} type="button" onClick={() => pd.unignorePayee(k)}
                      title="Stop ignoring this payee"
                      className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2.5 py-1 text-xs hover:bg-muted transition-colors">
                      {k}<span className="text-muted-foreground">×</span>
                    </button>
                  ))}
                </div>
              </details>
            )}
          </Section>
        )}
      </main>

      {taxOpen && (
        <TaxReports
          properties={pd.properties}
          /* Deliberately `attributed`, not `scoped`: tax years are picked inside
             the dialog and must not inherit the page's period or property chips. */
          rows={attributed.map((a) => ({ txn: a.txn, propertyId: a.propertyId, category: a.category }))}
          taxYears={pd.taxYears}
          onSaveTaxYear={pd.saveTaxYear}
          onClose={() => setTaxOpen(false)}
        />
      )}

      {editing && (
        <PropertyFormDialog
          property={editing === 'new' ? null : editing}
          accounts={accounts}
          onClose={() => setEditing(null)}
          onSave={async (p) => { await pd.saveProperty(p); setEditing(null); toast.success('Saved.'); }}
          onDelete={editing !== 'new' ? async () => {
            if (!confirm(`Delete ${editing.name}? Its tenants and tagging rules go too.`)) return;
            await pd.deleteProperty(editing.id); setEditing(null); toast.success('Deleted.');
          } : undefined}
        />
      )}

      {detail && (
        <PropertyDetailDialog
          property={detail}
          rows={byProperty.get(detail.id) ?? []}
          months={months}
          balance={balanceOf(detail)}
          returns={returnsByProperty.get(detail.id) ?? null}
          tenants={pd.tenants.filter((t) => t.propertyId === detail.id)}
          onSaveTenant={pd.saveTenant}
          onDeleteTenant={pd.deleteTenant}
          // Keeps the property, changes only the category.
          onRecategorize={(txnId, category) => pd.setOverride(txnId, detail.id, category)}
          onClose={() => setDetail(null)}
        />
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- pieces */

function CashFlowTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  const rows = payload.filter((p: any) => p.dataKey !== 'net' && Math.abs(Number(p.value)) > 0.5);
  const net = payload.find((p: any) => p.dataKey === 'net');
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2 shadow-md text-xs space-y-1">
      <p className="font-medium text-card-foreground">{label}</p>
      {rows.map((p: any) => (
        <p key={p.dataKey} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-sm" style={{ background: p.color }} />{p.name}
          </span>
          <span className="tabular-nums">{fmt(Math.abs(Number(p.value)))}</span>
        </p>
      ))}
      {net && (
        <p className="flex items-center justify-between gap-4 border-t border-border pt-1 font-semibold">
          <span>Net</span><span className="tabular-nums">{fmt(Number(net.value))}</span>
        </p>
      )}
    </div>
  );
}

const TONE_CHIP = {
  success: 'bg-success/10 text-success',
  warning: 'bg-warning/10 text-warning',
  danger: 'bg-destructive/10 text-destructive',
  accent: 'bg-accent/10 text-accent',
  primary: 'bg-primary/10 text-primary',
} as const;
type Tone = keyof typeof TONE_CHIP;

function Section({ title, icon: Icon, subtitle, tone = 'primary', children }: {
  title: string; icon: React.ComponentType<{ className?: string }>; subtitle?: string;
  tone?: Tone; children: React.ReactNode;
}) {
  return (
    <div className="bg-card rounded-2xl border border-border p-5 shadow-sm">
      <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
        <h2 className="flex items-center gap-2.5 font-semibold">
          <span className={cn('w-8 h-8 rounded-xl grid place-items-center shrink-0', TONE_CHIP[tone])}>
            <Icon className="w-4 h-4" />
          </span>
          {title}
        </h2>
        {subtitle && <span className="text-xs text-muted-foreground">{subtitle}</span>}
      </div>
      {children}
    </div>
  );
}

function Stat({ label, value, sub, tone, icon: Icon }: {
  label: string; value: string; sub?: string; tone?: 'success' | 'warning' | 'danger';
  icon?: React.ComponentType<{ className?: string }>;
}) {
  return (
    <div className="bg-card rounded-2xl border border-border p-4 shadow-sm">
      <div className="flex items-center gap-2">
        {Icon && (
          <span className={cn('w-7 h-7 rounded-lg grid place-items-center shrink-0', TONE_CHIP[tone ?? 'primary'])}>
            <Icon className="w-4 h-4" />
          </span>
        )}
        {/* Label stays in muted ink — the chip beside it carries the colour. */}
        <p className="text-xs text-muted-foreground">{label}</p>
      </div>
      <p className={cn('text-xl sm:text-2xl font-bold tabular-nums mt-2',
        tone === 'success' && 'text-success', tone === 'danger' && 'text-destructive', tone === 'warning' && 'text-warning')}>
        {value}
      </p>
      {sub && <p className="text-[11px] text-muted-foreground mt-0.5 truncate">{sub}</p>}
    </div>
  );
}

// Status is never colour alone — every pill carries an icon and a word, so it
// still reads in greyscale, in forced-colors mode, and for colourblind viewers.
function RentBadge({ status }: { status: 'paid' | 'partial' | 'late' | 'due' }) {
  const map = {
    paid: ['Paid', CheckCircle2, 'text-success bg-success/10'],
    partial: ['Partial', Clock, 'text-warning bg-warning/10'],
    late: ['Late', AlertTriangle, 'text-destructive bg-destructive/10'],
    due: ['Due', Clock, 'text-muted-foreground bg-muted'],
  } as const;
  const [label, Icon, cls] = map[status];
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold mt-1', cls)}>
      <Icon className="w-3 h-3" />{label}
    </span>
  );
}

function CategoryBars({ stats, isDark }: { stats: ReturnType<typeof computeStats>; isDark: boolean }) {
  const rows = EXPENSE_CATEGORIES
    .map((c) => ({ ...c, amount: stats.byCategory.get(c.key) ?? 0 }))
    .filter((r) => r.amount > 0)
    .sort((a, b) => b.amount - a.amount);
  const max = rows[0]?.amount ?? 1;
  if (!rows.length) return <p className="text-sm text-muted-foreground">No expenses in this period.</p>;
  // Each bar wears the same hue its group has in the cash-flow chart, so
  // "Mortgages & loans" is the same blue in both places.
  const colorFor = (k: CatKey) => {
    const g = CHART_GROUPS.find((x) => x.key === groupFor(k)) ?? CHART_GROUPS[CHART_GROUPS.length - 1];
    return isDark ? g.dark : g.light;
  };
  return (
    <div className="space-y-2.5">
      {rows.map((r) => (
        <div key={r.key}>
          <div className="flex items-center justify-between text-sm">
            <span className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: colorFor(r.key) }} />
              {r.label}
            </span>
            <span className="font-semibold tabular-nums">{fmt(r.amount)}</span>
          </div>
          <div className="h-2 rounded-full bg-muted overflow-hidden mt-1.5">
            <div className="h-full rounded-full transition-all"
              style={{ width: `${Math.max(2, (r.amount / max) * 100)}%`, background: colorFor(r.key) }} />
          </div>
        </div>
      ))}
    </div>
  );
}

function PropertyCard({ property, hue, rows, months, balance, returns, onOpen, onEdit }: {
  property: Property; hue: string; rows: { txn: FinanceTransaction; category: CatKey }[];
  months: number; balance: number | null;
  returns: ReturnType<typeof computeReturns> | null;
  onOpen: () => void; onEdit: () => void;
}) {
  const s = computeStats(rows);
  const equity = property.currentValue != null ? property.currentValue - (balance ?? 0) : null;
  const r = returns;
  const ownedPct = property.currentValue && equity != null
    ? Math.max(0, Math.min(100, (equity / property.currentValue) * 100)) : null;
  return (
    <div className="relative overflow-hidden bg-card rounded-2xl border border-border p-5 pt-6 shadow-sm transition-shadow hover:shadow-md">
      {/* Identity stripe — same hue this property wears in the rent roll */}
      <span className="absolute inset-x-0 top-0 h-1.5" style={{ background: hue }} />
      <div className="flex items-start justify-between gap-2">
        <button type="button" onClick={onOpen} className="min-w-0 text-left flex items-start gap-2.5">
          <span className="w-9 h-9 rounded-xl grid place-items-center shrink-0 mt-0.5"
            style={{ background: `${hue}1f`, color: hue }}>
            <Home className="w-4 h-4" />
          </span>
          <span className="min-w-0">
            <span className="block font-semibold truncate hover:underline">{property.name}</span>
            <span className="block text-xs text-muted-foreground truncate">{property.address || 'No address'}</span>
          </span>
        </button>
        <div className="flex items-center gap-1 shrink-0">
          {property.status !== 'active' && (
            <span className="text-[11px] uppercase font-semibold text-muted-foreground border border-border rounded-full px-2 py-0.5">{property.status}</span>
          )}
          <Button size="sm" variant="ghost" className="px-2" onClick={onEdit} aria-label="Edit"><Pencil className="w-4 h-4" /></Button>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 mt-3 text-sm">
        <div><p className="text-xs text-muted-foreground">In</p><p className="font-semibold text-success tabular-nums">{fmt(s.income)}</p></div>
        <div><p className="text-xs text-muted-foreground">Out</p><p className="font-semibold tabular-nums">{fmt(s.expenses)}</p></div>
        <div><p className="text-xs text-muted-foreground">Net</p>
          <p className={cn('font-semibold tabular-nums', s.net >= 0 ? 'text-success' : 'text-destructive')}>{fmt(s.net)}</p></div>
      </div>

      <div className="grid grid-cols-3 gap-2 mt-3 pt-3 border-t border-border text-sm">
        <div><p className="text-xs text-muted-foreground">Equity</p><p className="font-medium tabular-nums">{equity != null ? fmt(equity) : '—'}</p></div>
        <div title="Annualized over the last complete months"><p className="text-xs text-muted-foreground">Cap rate</p><p className="font-medium tabular-nums">{r ? pct(r.capRate) : '—'}</p></div>
        <div title="Annualized over the last complete months"><p className="text-xs text-muted-foreground">Cash-on-cash</p><p className="font-medium tabular-nums">{r ? pct(r.cashOnCash) : '—'}</p></div>
      </div>
      {ownedPct != null && (
        <div className="mt-3">
          <div className="h-1.5 rounded-full bg-muted overflow-hidden">
            <div className="h-full rounded-full transition-all" style={{ width: `${ownedPct}%`, background: hue }} />
          </div>
          <p className="text-[11px] text-muted-foreground mt-1">{Math.round(ownedPct)}% owned · {fmt(balance ?? 0)} left on the loan</p>
        </div>
      )}
      <button type="button" onClick={onOpen} className="text-xs text-primary hover:underline mt-3">View details & transactions →</button>
    </div>
  );
}

// Flat list for the top-level categories, then the Repairs & Maintenance
// subtree under a single heading — mirrors how the owner's other PM tool reads.
function CategoryOptions({ inflow }: { inflow: boolean }) {
  const cats = inflow ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  const top = cats.filter((c) => !c.group);
  const groups = [...new Set(cats.filter((c) => c.group).map((c) => c.group as string))];
  return (
    <>
      {top.map((c) => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)}
      {groups.map((g) => (
        <SelectGroup key={g}>
          <SelectLabel className="text-[11px] uppercase tracking-wide text-muted-foreground">{g}</SelectLabel>
          {cats.filter((c) => c.group === g).map((c) => (
            <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>
          ))}
        </SelectGroup>
      ))}
    </>
  );
}

function AssignRow({ txn, category, properties, onAssign, onIgnore, onIgnorePayee }: {
  txn: FinanceTransaction; category: CatKey; properties: Property[];
  onAssign: (propertyId: string, category: CatKey, all: boolean) => void;
  onIgnore: () => void; onIgnorePayee: () => void;
}) {
  const [cat, setCat] = useState<CatKey>(category);
  const inflow = isRentIn(txn) || txn.type === 'refund';
  return (
    <div className="rounded-lg border border-border p-3 space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium truncate">{txn.description || txn.merchantName}</p>
          <p className="text-xs text-muted-foreground">{format(parseISO(txn.date), 'MMM d, yyyy')}</p>
        </div>
        <span className={cn('font-semibold tabular-nums shrink-0', inflow ? 'text-success' : 'text-foreground')}>
          {inflow ? '+' : '−'}{fmt(txn.amount, true)}
        </span>
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <Select value={cat} onValueChange={(v) => setCat(v as CatKey)}>
          <SelectTrigger className="h-8 w-[150px] text-xs"><SelectValue /></SelectTrigger>
          <SelectContent className="max-h-72">
            <CategoryOptions inflow={inflow} />
          </SelectContent>
        </Select>
        <Select onValueChange={(v) => onAssign(v, cat, true)}>
          <SelectTrigger className="h-8 w-[190px] text-xs"><SelectValue placeholder="Always this payee →" /></SelectTrigger>
          <SelectContent>
            {properties.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select onValueChange={(v) => onAssign(v, cat, false)}>
          <SelectTrigger className="h-8 w-[150px] text-xs"><SelectValue placeholder="Just this one →" /></SelectTrigger>
          <SelectContent>
            {properties.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button size="sm" variant="ghost" className="h-8 text-xs text-muted-foreground" onClick={onIgnore}>Not a property cost</Button>
        <Button size="sm" variant="ghost" className="h-8 text-xs text-muted-foreground"
          onClick={onIgnorePayee} title={`Hide every transaction matching "${merchantKey(txn)}"`}>
          Always ignore this payee
        </Button>
      </div>
    </div>
  );
}

// Mirrors the real layout (KPI row, rent roll, property cards) so the page
// doesn't jump around once the data lands.
function LoadingSkeleton() {
  return (
    <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading properties">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="bg-card rounded-2xl border border-border p-4 shadow-sm space-y-2">
            <div className="h-3 w-20 rounded bg-muted" />
            <div className="h-6 w-28 rounded bg-muted" />
          </div>
        ))}
      </div>
      <div className="bg-card rounded-2xl border border-border p-4 shadow-sm space-y-3">
        <div className="h-4 w-28 rounded bg-muted" />
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex items-center justify-between rounded-lg border border-border p-3">
            <div className="space-y-2">
              <div className="h-4 w-36 rounded bg-muted" />
              <div className="h-3 w-24 rounded bg-muted" />
            </div>
            <div className="h-4 w-20 rounded bg-muted" />
          </div>
        ))}
      </div>
      <div className="bg-card rounded-2xl border border-border p-4 shadow-sm space-y-3">
        <div className="h-4 w-40 rounded bg-muted" />
        <div className="h-56 w-full rounded bg-muted" />
      </div>
    </div>
  );
}

function EmptyState({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="bg-card rounded-2xl border border-border p-10 shadow-sm text-center space-y-3">
      <div className="mx-auto w-12 h-12 rounded-xl bg-primary/10 flex items-center justify-center"><Home className="w-6 h-6 text-primary" /></div>
      <h2 className="text-lg font-semibold">Add your first property</h2>
      <p className="text-sm text-muted-foreground max-w-md mx-auto">
        Add each investment property with its purchase price, value and mortgage. Then tag the payees
        (rent, mortgage, HOA) once and every past and future transaction is tracked automatically.
      </p>
      <Button onClick={onAdd}><Plus className="w-4 h-4 mr-1" />Add property</Button>
      <p className="text-xs text-muted-foreground">If this stays empty, run <code>docs/setup-properties.sql</code> in Supabase first.</p>
    </div>
  );
}

/* --------------------------------------------------------------- dialogs */

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function PropertyFormDialog({ property, accounts, onClose, onSave, onDelete }: {
  property: Property | null;
  accounts: { id: string; name: string; lastFour: string | null; accountType: string }[];
  onClose: () => void;
  onSave: (p: Partial<Property> & { id?: string }) => Promise<void>;
  onDelete?: () => Promise<void>;
}) {
  const [f, setF] = useState<any>(() => ({
    name: property?.name ?? '', address: property?.address ?? '', status: property?.status ?? 'active',
    targetRent: property?.targetRent ?? '', rentDueDay: property?.rentDueDay ?? '',
    purchasePrice: property?.purchasePrice ?? '', purchaseDate: property?.purchaseDate ?? '',
    currentValue: property?.currentValue ?? '',
    mortgageAccountId: property?.mortgageAccountId ?? '', mortgageOriginal: property?.mortgageOriginal ?? '',
    mortgageBalance: property?.mortgageBalance ?? '', mortgageRate: property?.mortgageRate ?? '',
    mortgagePayment: property?.mortgagePayment ?? '', mortgageEscrow: property?.mortgageEscrow ?? '',
    loanNumber: property?.loanNumber ?? '', notes: property?.notes ?? '',
  }));
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF((s: any) => ({ ...s, [k]: e?.target ? e.target.value : e }));
  const n = (v: any) => (v === '' || v == null ? null : Number(v));

  const submit = async () => {
    if (!f.name.trim()) { toast.error('Name is required'); return; }
    setBusy(true);
    try {
      await onSave({
        id: property?.id, name: f.name.trim(), address: f.address, status: f.status,
        targetRent: n(f.targetRent), rentDueDay: n(f.rentDueDay),
        purchasePrice: n(f.purchasePrice), purchaseDate: f.purchaseDate || null, currentValue: n(f.currentValue),
        mortgageAccountId: f.mortgageAccountId || null, mortgageOriginal: n(f.mortgageOriginal),
        mortgageBalance: n(f.mortgageBalance), mortgageRate: n(f.mortgageRate), mortgagePayment: n(f.mortgagePayment),
        mortgageEscrow: n(f.mortgageEscrow), loanNumber: f.loanNumber,
        notes: f.notes,
      });
    } finally { setBusy(false); }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl w-[95vw] max-h-[90vh] overflow-hidden flex flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle>{property ? `Edit ${property.name}` : 'Add property'}</DialogTitle>
          <DialogDescription>Purchase and mortgage figures power equity, cap rate and cash-on-cash.</DialogDescription>
        </DialogHeader>
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden -mx-1 px-1 space-y-4">
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Name *"><Input value={f.name} onChange={set('name')} placeholder="Briarwood" /></Field>
            <Field label="Address"><Input value={f.address} onChange={set('address')} placeholder="123 Briarwood Ct" /></Field>
            <Field label="Status">
              <Select value={f.status} onValueChange={set('status')}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active (rented)</SelectItem>
                  <SelectItem value="vacant">Vacant</SelectItem>
                  <SelectItem value="sold">Sold</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Target rent / mo"><Input type="number" value={f.targetRent} onChange={set('targetRent')} placeholder="2400" /></Field>
              <Field label="Rent due day"><Input type="number" min={1} max={31} value={f.rentDueDay} onChange={set('rentDueDay')} placeholder="1" /></Field>
            </div>
          </div>

          <div>
            <p className="text-xs uppercase tracking-wide font-semibold text-muted-foreground mb-2">Purchase & value</p>
            <div className="grid sm:grid-cols-3 gap-3">
              <Field label="Purchase price"><Input type="number" value={f.purchasePrice} onChange={set('purchasePrice')} /></Field>
              <Field label="Purchase date"><Input type="date" value={f.purchaseDate ?? ''} onChange={set('purchaseDate')} /></Field>
              <Field label="Current value"><Input type="number" value={f.currentValue} onChange={set('currentValue')} /></Field>
            </div>
          </div>

          <div>
            <p className="text-xs uppercase tracking-wide font-semibold text-muted-foreground mb-2">Mortgage</p>
            <div className="grid sm:grid-cols-2 gap-3">
              <Field label="Linked loan account (for live balance)">
                <Select value={f.mortgageAccountId || 'none'} onValueChange={(v) => set('mortgageAccountId')(v === 'none' ? '' : v)}>
                  <SelectTrigger><SelectValue placeholder="Not linked" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Not linked</SelectItem>
                    {accounts.map((a) => (
                      <SelectItem key={a.id} value={a.id}>{a.name}{a.lastFour ? ` ••${a.lastFour}` : ''}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Balance (if not linked)"><Input type="number" value={f.mortgageBalance} onChange={set('mortgageBalance')} /></Field>
              <Field label="Original loan"><Input type="number" value={f.mortgageOriginal} onChange={set('mortgageOriginal')} /></Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Rate %"><Input type="number" step="0.001" value={f.mortgageRate} onChange={set('mortgageRate')} /></Field>
                <Field label="Payment / mo (total)"><Input type="number" step="0.01" value={f.mortgagePayment} onChange={set('mortgagePayment')} /></Field>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Escrow / mo (tax+ins)"><Input type="number" step="0.01" value={f.mortgageEscrow} onChange={set('mortgageEscrow')} /></Field>
                <Field label="Loan number"><Input value={f.loanNumber} onChange={set('loanNumber')} /></Field>
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground mt-2">
              With the balance, rate, payment and escrow, the principal/interest split is computed automatically
              each month — no need to re-enter it as the loan amortizes.
            </p>
          </div>

          <Field label="Notes"><Input value={f.notes} onChange={set('notes')} /></Field>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-border pt-3 shrink-0">
          {onDelete ? <Button variant="ghost" className="text-destructive" onClick={onDelete}><Trash2 className="w-4 h-4 mr-1" />Delete</Button> : <span />}
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button onClick={submit} disabled={busy}>{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Save'}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PropertyDetailDialog({ property, rows, months, balance, returns, tenants, onSaveTenant, onDeleteTenant, onRecategorize, onClose }: {
  property: Property; rows: { txn: FinanceTransaction; category: CatKey }[]; months: number;
  balance: number | null; returns: ReturnType<typeof computeReturns> | null; tenants: Tenant[];
  onSaveTenant: (t: Partial<Tenant> & { propertyId: string }) => Promise<void>;
  onDeleteTenant: (id: string) => Promise<void>;
  onRecategorize: (txnId: string, category: CatKey) => void;
  onClose: () => void;
}) {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';
  const s = computeStats(rows);
  const r = returns;
  const equity = property.currentValue != null ? property.currentValue - (balance ?? 0) : null;
  const [adding, setAdding] = useState(false);
  const [t, setT] = useState<any>({ name: '', monthlyRent: '', leaseStart: '', leaseEnd: '', email: '', phone: '' });

  const txns = rows.slice().sort((a, b) => (a.txn.date < b.txn.date ? 1 : -1));

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl w-[95vw] max-h-[90vh] overflow-hidden flex flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle>{property.name}</DialogTitle>
          <DialogDescription>{property.address || 'No address'}</DialogDescription>
        </DialogHeader>
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden -mx-1 px-1 space-y-5">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
            <div><p className="text-xs text-muted-foreground">Income</p><p className="font-semibold text-success">{fmt(s.income)}</p></div>
            <div><p className="text-xs text-muted-foreground">Expenses</p><p className="font-semibold">{fmt(s.expenses)}</p></div>
            <div><p className="text-xs text-muted-foreground">Net cash flow</p><p className={cn('font-semibold', s.net >= 0 ? 'text-success' : 'text-destructive')}>{fmt(s.net)}</p></div>
            <div><p className="text-xs text-muted-foreground">NOI (annualized)</p><p className="font-semibold">{r ? fmt(r.annualNoi) : '—'}</p></div>
            <div><p className="text-xs text-muted-foreground">Value</p><p className="font-medium">{property.currentValue != null ? fmt(property.currentValue) : '—'}</p></div>
            <div><p className="text-xs text-muted-foreground">Mortgage</p><p className="font-medium">{balance != null ? fmt(balance) : '—'}</p></div>
            <div><p className="text-xs text-muted-foreground">Equity</p><p className="font-medium">{equity != null ? fmt(equity) : '—'}</p></div>
            <div title="Annualized over the last complete months"><p className="text-xs text-muted-foreground">Cap / CoC</p><p className="font-medium">{r ? `${pct(r.capRate)} / ${pct(r.cashOnCash)}` : '—'}</p></div>
          </div>

          {(() => {
            const split = computePaymentSplit(property, balance);
            if (!split.payment) return null;
            return (
              <div>
                <p className="text-xs uppercase tracking-wide font-semibold text-muted-foreground mb-2">Mortgage payment breakdown</p>
                <div className="rounded-lg border border-border p-3">
                  <div className="flex items-baseline justify-between flex-wrap gap-2">
                    <span className="text-lg font-bold tabular-nums">
                      {fmt(split.payment, true)}<span className="text-xs text-muted-foreground font-normal">/mo</span>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {property.mortgageRate != null ? `${property.mortgageRate}%` : ''}
                      {property.loanNumber ? ` · loan #${property.loanNumber}` : ''}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 mt-2 text-sm">
                    <div><p className="text-xs text-muted-foreground">Principal</p>
                      <p className="font-medium tabular-nums text-success">{split.principal != null ? fmt(split.principal, true) : '—'}</p></div>
                    <div><p className="text-xs text-muted-foreground">Interest</p>
                      <p className="font-medium tabular-nums">{split.interest != null ? fmt(split.interest, true) : '—'}</p></div>
                    <div><p className="text-xs text-muted-foreground">Escrow</p>
                      <p className="font-medium tabular-nums">{fmt(split.escrow, true)}</p></div>
                  </div>
                  {split.interest != null && (
                    <p className="text-[11px] text-muted-foreground mt-2">
                      Principal builds equity (~{fmt((split.principal ?? 0) * 12)}/yr) and isn't an expense.
                      Interest (~{fmt(split.interest * 12)}/yr){split.escrow ? ' and escrow (taxes + insurance)' : ''} are deductible.
                    </p>
                  )}
                </div>
              </div>
            );
          })()}

          <div>
            <p className="text-xs uppercase tracking-wide font-semibold text-muted-foreground mb-2">Expenses by category</p>
            <CategoryBars stats={s} isDark={isDark} />
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs uppercase tracking-wide font-semibold text-muted-foreground flex items-center gap-1.5"><Users className="w-3.5 h-3.5" />Tenants & leases</p>
              <Button size="sm" variant="outline" onClick={() => setAdding((v) => !v)}>{adding ? 'Cancel' : 'Add tenant'}</Button>
            </div>
            {adding && (
              <div className="rounded-lg border border-border p-3 space-y-2 mb-2">
                <div className="grid sm:grid-cols-2 gap-2">
                  <Input placeholder="Tenant name" value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} />
                  <Input type="number" placeholder="Monthly rent" value={t.monthlyRent} onChange={(e) => setT({ ...t, monthlyRent: e.target.value })} />
                  <Input type="date" value={t.leaseStart} onChange={(e) => setT({ ...t, leaseStart: e.target.value })} />
                  <Input type="date" value={t.leaseEnd} onChange={(e) => setT({ ...t, leaseEnd: e.target.value })} />
                  <Input placeholder="Email" value={t.email} onChange={(e) => setT({ ...t, email: e.target.value })} />
                  <Input placeholder="Phone" value={t.phone} onChange={(e) => setT({ ...t, phone: e.target.value })} />
                </div>
                <Button size="sm" onClick={async () => {
                  if (!t.name.trim()) { toast.error('Name required'); return; }
                  await onSaveTenant({
                    propertyId: property.id, name: t.name.trim(),
                    monthlyRent: t.monthlyRent === '' ? null : Number(t.monthlyRent),
                    leaseStart: t.leaseStart || null, leaseEnd: t.leaseEnd || null,
                    email: t.email || null, phone: t.phone || null, isActive: true,
                  });
                  setT({ name: '', monthlyRent: '', leaseStart: '', leaseEnd: '', email: '', phone: '' });
                  setAdding(false); toast.success('Tenant added.');
                }}>Save tenant</Button>
              </div>
            )}
            {tenants.length === 0 ? (
              <p className="text-sm text-muted-foreground">No tenants yet.</p>
            ) : (
              <div className="space-y-1.5">
                {tenants.map((tn) => {
                  const expiring = tn.leaseEnd && (new Date(tn.leaseEnd).getTime() - Date.now()) / 86400000 < 60;
                  return (
                    <div key={tn.id} className="flex items-center justify-between gap-2 rounded-lg border border-border p-2.5">
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate">{tn.name}</p>
                        <p className="text-xs text-muted-foreground truncate">
                          {tn.monthlyRent != null ? `${fmt(tn.monthlyRent)}/mo` : 'No rent set'}
                          {tn.leaseEnd ? ` · lease ends ${format(parseISO(tn.leaseEnd), 'MMM d, yyyy')}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {expiring && <span className="text-xs text-warning flex items-center gap-1"><AlertTriangle className="w-3 h-3" />expiring</span>}
                        <Button size="sm" variant="ghost" className="px-2" onClick={() => onDeleteTenant(tn.id)} aria-label="Remove tenant">
                          <Trash2 className="w-4 h-4 text-destructive" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div>
            <p className="text-xs uppercase tracking-wide font-semibold text-muted-foreground mb-2">Transactions ({txns.length})</p>
            {txns.length === 0 ? <p className="text-sm text-muted-foreground">Nothing in this period.</p> : (
              <div className="divide-y divide-border/60">
                {txns.slice(0, 200).map(({ txn, category }) => {
                  const inflow = isRentIn(txn) || txn.type === 'refund';
                  return (
                    <div key={txn.id} className="flex items-center justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <p className="text-sm truncate">{txn.description || txn.merchantName}</p>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="text-xs text-muted-foreground shrink-0">{format(parseISO(txn.date), 'MMM d, yyyy')}</span>
                          {/* Re-categorise in place — otherwise a mis-tagged
                              transaction could never be corrected once assigned. */}
                          <Select value={category} onValueChange={(v) => onRecategorize(txn.id, v as CatKey)}>
                            <SelectTrigger className="h-6 w-auto gap-1 border-0 bg-transparent px-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted focus:ring-0">
                              <SelectValue>{catLabel(category)}</SelectValue>
                            </SelectTrigger>
                            <SelectContent className="max-h-72">
                              <CategoryOptions inflow={inflow} />
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                      <span className={cn('text-sm font-semibold tabular-nums shrink-0', inflow ? 'text-success' : 'text-foreground')}>
                        {inflow ? '+' : '−'}{fmt(txn.amount, true)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
