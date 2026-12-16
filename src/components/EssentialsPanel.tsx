import { useMemo } from 'react';
import { format, parseISO } from 'date-fns';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { useTheme } from 'next-themes';
import { Lock, Unlock, ShieldCheck } from 'lucide-react';
import { cn } from '@/lib/utils';
import { FinanceTransaction } from '@/hooks/useFinanceData';
import { RecurringCharge } from '@/utils/recurring';
import { Essentiality, essentialityOf, median } from '@/utils/essentials';

// Validated with the dataviz validator against both surfaces:
// light worst-adjacent dE 31.5 (protan) / 37.5 normal; dark 27.3 / 29.3.
const C = {
  essential: { light: '#2a78d6', dark: '#3987e5' },
  discretionary: { light: '#eda100', dark: '#b8840e' },
};

const fmt = (n: number) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

export default function EssentialsPanel({
  txns, outflow, merchantKeyOf, availableCash, recurring, overrides, onSetLevel,
}: {
  txns: FinanceTransaction[];
  outflow: (t: FinanceTransaction) => number;
  merchantKeyOf: (t: FinanceTransaction) => string;
  availableCash: number;
  recurring: RecurringCharge[];
  overrides: Map<string, Essentiality>;
  onSetLevel: (key: string, level: Essentiality | null) => void;
}) {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';
  const col = (k: keyof typeof C) => (isDark ? C[k].dark : C[k].light);

  const curMonth = format(new Date(), 'yyyy-MM');

  const { months, nut, discretionaryTypical, income, payees } = useMemo(() => {
    const byMonth = new Map<string, { essential: number; discretionary: number; income: number }>();
    const byPayee = new Map<string, { key: string; label: string; level: Essentiality; total: number; months: Set<string>; last: string }>();

    for (const t of txns) {
      const m = t.date.slice(0, 7);
      const row = byMonth.get(m) ?? { essential: 0, discretionary: 0, income: 0 };
      if (t.type === 'income') row.income += t.amount;
      const amt = outflow(t);
      if (amt > 0) {
        const key = merchantKeyOf(t);
        const level = essentialityOf(t, key, overrides);
        row[level] += amt;
        const p = byPayee.get(key) ?? {
          key, label: t.merchantName || t.description || key, level, total: 0, months: new Set<string>(), last: t.date,
        };
        p.total += amt;
        p.months.add(m);
        p.level = level;
        if (t.date > p.last) p.last = t.date;
        byPayee.set(key, p);
      }
      byMonth.set(m, row);
    }

    // Last 12 months ending with the current one.
    const keys: string[] = [];
    const now = new Date();
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
    const rows = keys.map((k) => {
      const r = byMonth.get(k) ?? { essential: 0, discretionary: 0, income: 0 };
      return {
        key: k,
        label: format(parseISO(`${k}-01`), 'MMM'),
        essential: Math.round(r.essential),
        discretionary: Math.round(r.discretionary),
        income: Math.round(r.income),
        partial: k === curMonth,
      };
    });

    // The current month is partial — including it would understate the nut and
    // flatter the runway, so every headline uses COMPLETE months only.
    const complete = rows.filter((r) => !r.partial && (r.essential > 0 || r.discretionary > 0));
    const last3 = complete.slice(-3);

    return {
      months: rows,
      nut: median(last3.map((r) => r.essential)),
      discretionaryTypical: median(last3.map((r) => r.discretionary)),
      income: median(complete.slice(-3).map((r) => r.income)),
      payees: [...byPayee.values()].sort((a, b) => b.total - a.total),
    };
  }, [txns, outflow, merchantKeyOf, overrides, curMonth]);

  const runway = nut > 0 ? availableCash / nut : null;
  const pctOfIncome = income > 0 ? (nut / income) * 100 : null;
  const essentialPayees = payees.filter((p) => p.level === 'essential').slice(0, 40);
  const recurringByKey = useMemo(() => new Map(recurring.map((r) => [r.key, r])), [recurring]);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Tile label="Monthly must" value={fmt(nut)} sub="median, last 3 full months" tone="primary" icon={Lock} />
        <Tile label="Discretionary" value={fmt(discretionaryTypical)} sub="typical month" tone="warning" icon={Unlock} />
        <Tile
          label="Runway"
          value={runway == null ? '—' : `${runway.toFixed(1)} mo`}
          sub={`${fmt(availableCash)} cash ÷ must`}
          tone={runway == null ? 'primary' : runway >= 6 ? 'success' : runway >= 3 ? 'warning' : 'danger'}
          icon={ShieldCheck}
        />
        <Tile
          label="Must vs income"
          value={pctOfIncome == null ? '—' : `${Math.round(pctOfIncome)}%`}
          sub={income > 0 ? `of ${fmt(income)}/mo` : 'no income data'}
          tone={pctOfIncome == null ? 'primary' : pctOfIncome <= 50 ? 'success' : pctOfIncome <= 70 ? 'warning' : 'danger'}
        />
      </div>

      <div className="bg-card rounded-2xl border border-border p-4 shadow-sm">
        <p className="text-sm font-semibold mb-3">Essential vs discretionary, last 12 months</p>
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={months} margin={{ top: 4, right: 4, left: -16, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={isDark ? '#ffffff14' : '#00000010'} />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
              <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false}
                tickFormatter={(v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(v))} />
              <Tooltip
                contentStyle={{
                  background: isDark ? '#101a2d' : '#ffffff',
                  border: `1px solid ${isDark ? '#ffffff22' : '#00000014'}`,
                  borderRadius: 12, fontSize: 12,
                }}
                formatter={(v: number, n: string) => [fmt(v), n]}
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {/* 2px surface gap between stacked segments */}
              <Bar dataKey="essential" name="Essential" stackId="s" fill={col('essential')} stroke={isDark ? '#101a2d' : '#ffffff'} strokeWidth={2} />
              <Bar dataKey="discretionary" name="Discretionary" stackId="s" fill={col('discretionary')} stroke={isDark ? '#101a2d' : '#ffffff'} strokeWidth={2} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <p className="text-xs text-muted-foreground mt-2">
          The current month is partial — the headline figures above use complete months only.
        </p>
      </div>

      <div className="bg-card rounded-2xl border border-border p-4 shadow-sm">
        <p className="text-sm font-semibold">What makes up your must</p>
        <p className="text-xs text-muted-foreground mb-3">
          Classified automatically from the category. Click a payee to move it — the change applies to
          every transaction from that payee, past and future.
        </p>
        <div className="space-y-1.5 max-h-80 overflow-y-auto">
          {essentialPayees.length === 0 && (
            <p className="text-sm text-muted-foreground py-4 text-center">Nothing classified as essential yet.</p>
          )}
          {essentialPayees.map((p) => {
            const perMonth = p.total / Math.max(1, p.months.size);
            const rec = recurringByKey.get(p.key);
            return (
              <div key={p.key} className="flex items-center justify-between gap-3 rounded-lg border border-border p-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{p.label}</p>
                  <p className="text-xs text-muted-foreground truncate">
                    {rec ? `${rec.cadence} · next ~${format(parseISO(rec.nextExpectedDate), 'MMM d')}` : `${p.months.size} month${p.months.size === 1 ? '' : 's'}`}
                    {' · last '}{format(parseISO(p.last), 'MMM d')}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-sm font-semibold tabular-nums">{fmt(perMonth)}<span className="text-muted-foreground font-normal text-xs">/mo</span></span>
                  <button
                    type="button"
                    onClick={() => onSetLevel(p.key, 'discretionary')}
                    className="text-xs text-muted-foreground hover:text-foreground border border-border rounded-full px-2 py-0.5 transition-colors"
                    title="Move to discretionary"
                  >
                    not a must
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="bg-card rounded-2xl border border-border p-4 shadow-sm">
        <p className="text-sm font-semibold mb-1">Discretionary — anything here that's actually a must?</p>
        <p className="text-xs text-muted-foreground mb-3">Top discretionary payees. Move any that you can't stop paying.</p>
        <div className="space-y-1.5 max-h-60 overflow-y-auto">
          {payees.filter((p) => p.level === 'discretionary').slice(0, 25).map((p) => (
            <div key={p.key} className="flex items-center justify-between gap-3 rounded-lg border border-border p-2.5">
              <p className="text-sm truncate min-w-0">{p.label}</p>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-sm tabular-nums">{fmt(p.total / Math.max(1, p.months.size))}<span className="text-muted-foreground text-xs">/mo</span></span>
                <button
                  type="button"
                  onClick={() => onSetLevel(p.key, 'essential')}
                  className="text-xs text-muted-foreground hover:text-foreground border border-border rounded-full px-2 py-0.5 transition-colors"
                  title="Move to essential"
                >
                  it's a must
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Tile({ label, value, sub, tone, icon: Icon }: {
  label: string; value: string; sub?: string;
  tone: 'primary' | 'success' | 'warning' | 'danger';
  icon?: React.ComponentType<{ className?: string }>;
}) {
  const chip = {
    primary: 'bg-primary/10 text-primary',
    success: 'bg-success/10 text-success',
    warning: 'bg-warning/10 text-warning',
    danger: 'bg-destructive/10 text-destructive',
  }[tone];
  const text = {
    primary: '', success: 'text-success', warning: 'text-warning', danger: 'text-destructive',
  }[tone];
  return (
    <div className="bg-card rounded-2xl border border-border p-4 shadow-sm">
      <div className="flex items-center gap-2">
        {Icon && <span className={cn('w-7 h-7 rounded-lg grid place-items-center shrink-0', chip)}><Icon className="w-4 h-4" /></span>}
        <p className="text-xs text-muted-foreground">{label}</p>
      </div>
      <p className={cn('text-xl sm:text-2xl font-bold tabular-nums mt-2', text)}>{value}</p>
      {sub && <p className="text-[11px] text-muted-foreground mt-0.5 truncate">{sub}</p>}
    </div>
  );
}
