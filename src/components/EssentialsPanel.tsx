import { useMemo } from 'react';
import { format, parseISO } from 'date-fns';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { useTheme } from 'next-themes';
import { Lock, Unlock, ShieldCheck, Wand2 } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { FinanceTransaction } from '@/hooks/useFinanceData';
import { RecurringCharge } from '@/utils/recurring';
import { Essentiality, defaultEssentiality, median } from '@/utils/essentials';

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
  manualOnly, onManualOnlyChange,
}: {
  txns: FinanceTransaction[];
  outflow: (t: FinanceTransaction) => number;
  merchantKeyOf: (t: FinanceTransaction) => string;
  availableCash: number;
  recurring: RecurringCharge[];
  overrides: Map<string, Essentiality>;
  onSetLevel: (key: string, level: Essentiality | null) => void;
  manualOnly: boolean;
  onManualOnlyChange: (v: boolean) => void;
}) {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';
  const col = (k: keyof typeof C) => (isDark ? C[k].dark : C[k].light);

  const curMonth = format(new Date(), 'yyyy-MM');

  const { months, nut, discretionaryTypical, income, payees } = useMemo(() => {
    const byMonth = new Map<string, { essential: number; discretionary: number; income: number }>();
    const byPayee = new Map<string, { key: string; label: string; level: Essentiality; manual: boolean; total: number; months: Set<string>; last: string }>();

    for (const t of txns) {
      const m = t.date.slice(0, 7);
      const row = byMonth.get(m) ?? { essential: 0, discretionary: 0, income: 0 };
      if (t.type === 'income') row.income += t.amount;
      const amt = outflow(t);
      if (amt > 0) {
        const key = merchantKeyOf(t);
        // In manual mode NOTHING counts as essential until it's been marked —
        // the owner found the category guesses swept in too much.
        const level: Essentiality = overrides.get(key)
          ?? (manualOnly ? 'discretionary' : defaultEssentiality(t));
        row[level] += amt;
        const p = byPayee.get(key) ?? {
          key, label: t.merchantName || t.description || key, level,
          manual: overrides.has(key), total: 0, months: new Set<string>(), last: t.date,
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
  }, [txns, outflow, merchantKeyOf, overrides, curMonth, manualOnly]);

  const runway = nut > 0 ? availableCash / nut : null;
  const pctOfIncome = income > 0 ? (nut / income) * 100 : null;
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
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <p className="text-sm font-semibold">Mark your essentials</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              Every payee, biggest first. A choice applies to all of that payee's transactions,
              past and future.
            </p>
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground shrink-0 cursor-pointer">
            <Wand2 className="w-3.5 h-3.5" />
            Auto-classify
            <Switch checked={!manualOnly} onCheckedChange={(v) => onManualOnlyChange(!v)} />
          </label>
        </div>
        <p className="text-[11px] text-muted-foreground mt-2 mb-3">
          {manualOnly
            ? 'Manual mode: nothing counts as essential until you mark it.'
            : 'Auto mode: rent, utilities, loans, insurance, medical, groceries and childcare are assumed essential until you say otherwise.'}
        </p>
        <div className="space-y-1.5 max-h-[28rem] overflow-y-auto">
          {payees.length === 0 && (
            <p className="text-sm text-muted-foreground py-4 text-center">No personal spending in range.</p>
          )}
          {payees.slice(0, 120).map((p) => {
            const perMonth = p.total / Math.max(1, p.months.size);
            const rec = recurringByKey.get(p.key);
            return (
              <div key={p.key} className="flex items-center justify-between gap-3 rounded-lg border border-border p-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{p.label}</p>
                  <p className="text-xs text-muted-foreground truncate">
                    {rec ? `${rec.cadence} · next ~${format(parseISO(rec.nextExpectedDate), 'MMM d')}` : `${p.months.size} month${p.months.size === 1 ? '' : 's'}`}
                    {' · last '}{format(parseISO(p.last), 'MMM d')}
                    {!p.manual && !manualOnly && <span className="ml-1.5 opacity-60">auto</span>}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-sm font-semibold tabular-nums">
                    {fmt(perMonth)}<span className="text-muted-foreground font-normal text-xs">/mo</span>
                  </span>
                  <div className="inline-flex items-center rounded-lg bg-muted p-0.5">
                    <button type="button" onClick={() => onSetLevel(p.key, 'essential')}
                      className={cn('px-2 py-1 rounded-md text-xs font-medium transition-colors',
                        p.level === 'essential' ? 'bg-card shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground')}>
                      Must
                    </button>
                    <button type="button" onClick={() => onSetLevel(p.key, 'discretionary')}
                      className={cn('px-2 py-1 rounded-md text-xs font-medium transition-colors',
                        p.level === 'discretionary' ? 'bg-card shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground')}>
                      Optional
                    </button>
                  </div>
                  {p.manual && (
                    <button type="button" onClick={() => onSetLevel(p.key, null)}
                      title="Clear — revert to automatic" className="text-xs text-muted-foreground hover:text-foreground">
                      ×
                    </button>
                  )}
                </div>
              </div>
            );
          })}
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
