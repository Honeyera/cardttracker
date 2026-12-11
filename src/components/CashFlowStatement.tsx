import { useMemo, useState } from 'react';
import { format } from 'date-fns';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { FinanceTransaction } from '@/hooks/useFinanceData';
import { Property } from '@/hooks/usePropertyData';
import { CatKey, isRentIn, isMoneyOut, paymentSplits } from '@/utils/propertyFinance';

type Row = { txn: FinanceTransaction; propertyId?: string | null; category: CatKey };

// Government rent assistance is shown on its own line: it's rent, but it arrives
// from an agency on a different schedule than the tenant's own payment, and
// owners track the two separately.
const ASSISTANCE = /rental ast|housing author|section 8|hud |dept of community|dca /i;

const OPEX: { label: string; cats: CatKey[] }[] = [
  { label: 'Management Fees', cats: ['management'] },
  { label: 'Repairs & Maintenance', cats: ['repairs', 'maintenance', 'cleaning', 'painting', 'electrical', 'plumbing', 'hvac', 'appliance', 'roof', 'doors_windows', 'security_locks', 'pest', 'landscaping', 'pool_spa', 'snow', 'supplies', 'permits', 'labor', 'consumables'] },
  { label: 'Property Taxes', cats: ['tax'] },
  { label: 'Insurance', cats: ['insurance'] },
  { label: 'HOA Dues', cats: ['hoa'] },
  { label: 'Utilities', cats: ['utilities'] },
  { label: 'Legal & Professional', cats: ['legal'] },
  { label: 'Admin & Other', cats: ['other'] },
];

// Accounting convention: negatives in parentheses, zero as a muted dash.
const money = (n: number) => {
  if (Math.abs(n) < 0.5) return '0';
  const s = Math.round(Math.abs(n)).toLocaleString('en-US');
  return n < 0 ? `(${s})` : s;
};

export default function CashFlowStatement({ properties, rows }: {
  properties: Property[];
  rows: Row[];
}) {
  const [propFilter, setPropFilter] = useState<string>('all');
  const [mode, setMode] = useState<'t12' | 'ytd'>('t12');

  // Column keys, oldest first — trailing 12 months, or Jan..now this year.
  const months = useMemo(() => {
    const out: string[] = [];
    const now = new Date();
    if (mode === 't12') {
      for (let i = 11; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
      }
    } else {
      for (let m = 0; m <= now.getMonth(); m++) {
        out.push(`${now.getFullYear()}-${String(m + 1).padStart(2, '0')}`);
      }
    }
    return out;
  }, [mode]);

  const scoped = useMemo(
    () => rows.filter((r) => typeof r.propertyId === 'string'
      && (propFilter === 'all' || r.propertyId === propFilter)),
    [rows, propFilter],
  );

  // Cash basis on the posting date — this is a cash flow statement, so it shows
  // the month money actually moved, not the month rent was "for".
  const monthOf = (t: FinanceTransaction) => t.date.slice(0, 7);

  const splits = useMemo(() => {
    const m = new Map<string, { interest: number; principal: number; escrow: number }>();
    for (const p of properties) {
      const pays = scoped
        .filter((r) => r.propertyId === p.id && r.category === 'mortgage' && isMoneyOut(r.txn))
        .map((r) => r.txn);
      if (pays.length) for (const [k, v] of paymentSplits(p, pays)) m.set(k, v);
    }
    return m;
  }, [properties, scoped]);

  const data = useMemo(() => {
    const zero = () => Object.fromEntries(months.map((k) => [k, 0])) as Record<string, number>;
    const add = (acc: Record<string, number>, k: string, v: number) => {
      if (k in acc) acc[k] += v;
    };

    const rents = zero(), assistance = zero(), otherInc = zero();
    const opex = OPEX.map(() => zero());
    const interest = zero(), principal = zero(), escrow = zero(), debt = zero();
    const capex = zero(), transfers = zero(), deposits = zero();

    for (const r of scoped) {
      const k = monthOf(r.txn);
      const amt = r.txn.amount;
      if (isRentIn(r.txn) || r.txn.type === 'refund') {
        const text = `${r.txn.description ?? ''} ${r.txn.merchantName ?? ''}`;
        if (r.category === 'rent' && ASSISTANCE.test(text)) add(assistance, k, amt);
        else if (r.category === 'rent') add(rents, k, amt);
        else add(otherInc, k, amt);
        continue;
      }
      if (!isMoneyOut(r.txn)) continue;
      if (r.category === 'transfers') { add(transfers, k, amt); continue; }
      if (r.category === 'security_deposit') { add(deposits, k, amt); continue; }
      if (r.category === 'capex') { add(capex, k, amt); continue; }
      if (r.category === 'mortgage') {
        add(debt, k, amt);
        const s = splits.get(r.txn.id);
        if (s) { add(interest, k, s.interest); add(principal, k, s.principal); add(escrow, k, s.escrow); }
        continue;
      }
      const gi = OPEX.findIndex((g) => g.cats.includes(r.category));
      if (gi >= 0) add(opex[gi], k, amt);
      else add(opex[OPEX.length - 1], k, amt);
    }

    const totalIncome = zero(), totalOpex = zero(), noi = zero(), netCash = zero(), dscr = zero();
    for (const k of months) {
      totalIncome[k] = rents[k] + assistance[k] + otherInc[k];
      totalOpex[k] = opex.reduce((s, g) => s + g[k], 0);
      noi[k] = totalIncome[k] - totalOpex[k];
      netCash[k] = noi[k] - debt[k] - capex[k];
      dscr[k] = debt[k] > 0 ? noi[k] / debt[k] : 0;
    }
    return { rents, assistance, otherInc, opex, totalIncome, totalOpex, noi, interest, principal, escrow, debt, capex, netCash, dscr, transfers, deposits };
  }, [scoped, months, splits]);

  const sum = (r: Record<string, number>) => months.reduce((s, k) => s + r[k], 0);
  const label = (k: string) => format(new Date(Number(k.slice(0, 4)), Number(k.slice(5, 7)) - 1, 1), 'MMM yy');

  const exportCsv = () => {
    const out: (string | number)[][] = [['', ...months.map(label), 'Total']];
    const push = (name: string, r: Record<string, number>) =>
      out.push([name, ...months.map((k) => Math.round(r[k])), Math.round(sum(r))]);
    push('Rents', data.rents);
    push('Housing assistance', data.assistance);
    push('Other income', data.otherInc);
    push('TOTAL INCOME', data.totalIncome);
    OPEX.forEach((g, i) => push(g.label, data.opex[i]));
    push('TOTAL OPERATING EXPENSES', data.totalOpex);
    push('NET OPERATING INCOME', data.noi);
    push('  Interest', data.interest);
    push('  Principal', data.principal);
    push('  Escrow', data.escrow);
    push('TOTAL DEBT SERVICE', data.debt);
    out.push(['DSCR', ...months.map((k) => (data.debt[k] > 0 ? data.dscr[k].toFixed(2) : '')), '']);
    push('CAPITAL EXPENSES', data.capex);
    push('NET CASH FLOW', data.netCash);
    push('Transfers (excluded)', data.transfers);
    const csv = out.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url; a.download = `cash-flow-${months[0]}-to-${months[months.length - 1]}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  const Line = ({ name, row, tone, indent, strong }: {
    name: string; row: Record<string, number>;
    tone?: 'noi' | 'net' | 'subtotal'; indent?: boolean; strong?: boolean;
  }) => (
    <tr className={cn(
      tone === 'noi' && 'bg-primary/5',
      tone === 'net' && 'bg-success/10',
      tone === 'subtotal' && 'bg-muted/60',
    )}>
      <td className={cn('sticky left-0 z-10 py-1.5 pr-3 pl-2 whitespace-nowrap bg-card',
        tone === 'noi' && 'bg-[hsl(var(--primary)/0.05)]',
        tone === 'net' && 'bg-[hsl(var(--success)/0.1)]',
        tone === 'subtotal' && 'bg-muted',
        indent && 'pl-6', (strong || tone) && 'font-semibold')}>
        {name}
      </td>
      {months.map((k) => (
        <td key={k} className={cn('py-1.5 px-3 text-right tabular-nums whitespace-nowrap',
          Math.abs(row[k]) < 0.5 && 'text-muted-foreground/50',
          row[k] < 0 && 'text-destructive')}>
          {money(row[k])}
        </td>
      ))}
      <td className={cn('py-1.5 px-3 text-right tabular-nums font-semibold whitespace-nowrap border-l border-border',
        sum(row) < 0 && 'text-destructive')}>
        {money(sum(row))}
      </td>
    </tr>
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Select value={propFilter} onValueChange={setPropFilter}>
            <SelectTrigger className="h-8 w-[200px] text-sm"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All properties</SelectItem>
              {properties.filter((p) => p.status !== 'sold').map((p) => (
                <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="inline-flex items-center gap-1 rounded-xl bg-muted p-1">
            {([['t12', 'Trailing 12'], ['ytd', 'This year']] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => setMode(k)}
                className={cn('px-3 h-7 rounded-lg text-xs font-medium transition-colors',
                  mode === k ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                {l}
              </button>
            ))}
          </div>
        </div>
        <Button size="sm" variant="outline" onClick={exportCsv}>
          <Download className="w-4 h-4 mr-1" /> CSV
        </Button>
      </div>

      <div className="overflow-x-auto border border-border rounded-xl">
        <table className="text-xs min-w-max">
          <thead>
            <tr className="bg-muted/60">
              <th className="sticky left-0 z-10 bg-muted text-left py-2 pl-2 pr-3 font-semibold whitespace-nowrap">
                {mode === 't12' ? 'Trailing 12 months' : `${new Date().getFullYear()} to date`}
              </th>
              {months.map((k) => (
                <th key={k} className="py-2 px-3 text-right font-semibold whitespace-nowrap">{label(k)}</th>
              ))}
              <th className="py-2 px-3 text-right font-semibold border-l border-border">Total</th>
            </tr>
          </thead>
          <tbody>
            <tr><td colSpan={months.length + 2} className="pt-3 pb-1 pl-2 text-[11px] uppercase tracking-wide text-muted-foreground font-semibold">Income</td></tr>
            <Line name="Rents" row={data.rents} indent />
            <Line name="Housing assistance" row={data.assistance} indent />
            <Line name="Other income" row={data.otherInc} indent />
            <Line name="Total Income" row={data.totalIncome} tone="subtotal" />

            <tr><td colSpan={months.length + 2} className="pt-3 pb-1 pl-2 text-[11px] uppercase tracking-wide text-muted-foreground font-semibold">Operating expenses</td></tr>
            {OPEX.map((g, i) => <Line key={g.label} name={g.label} row={data.opex[i]} indent />)}
            <Line name="Total Operating Expenses" row={data.totalOpex} tone="subtotal" />

            <Line name="NET OPERATING INCOME" row={data.noi} tone="noi" />

            <tr><td colSpan={months.length + 2} className="pt-3 pb-1 pl-2 text-[11px] uppercase tracking-wide text-muted-foreground font-semibold">Debt service</td></tr>
            <Line name="Interest" row={data.interest} indent />
            <Line name="Principal (equity)" row={data.principal} indent />
            <Line name="Escrow (tax + insurance)" row={data.escrow} indent />
            <Line name="Total Debt Service" row={data.debt} tone="subtotal" />
            <tr>
              <td className="sticky left-0 z-10 bg-card py-1.5 pl-6 pr-3 whitespace-nowrap text-muted-foreground">
                Debt service coverage (DSCR)
              </td>
              {months.map((k) => (
                <td key={k} className={cn('py-1.5 px-3 text-right tabular-nums whitespace-nowrap',
                  data.debt[k] > 0 && data.dscr[k] < 1.2 ? 'text-warning font-medium' : 'text-muted-foreground')}>
                  {data.debt[k] > 0 ? `${data.dscr[k].toFixed(2)}x` : '—'}
                </td>
              ))}
              <td className="py-1.5 px-3 text-right tabular-nums font-semibold border-l border-border">
                {sum(data.debt) > 0 ? `${(sum(data.noi) / sum(data.debt)).toFixed(2)}x` : '—'}
              </td>
            </tr>

            <tr><td colSpan={months.length + 2} className="pt-3 pb-1 pl-2 text-[11px] uppercase tracking-wide text-muted-foreground font-semibold">Capital expenses</td></tr>
            <Line name="Capital Expenses" row={data.capex} indent />

            <Line name="NET CASH FLOW" row={data.netCash} tone="net" />

            {(sum(data.transfers) !== 0 || sum(data.deposits) !== 0) && (
              <>
                <tr><td colSpan={months.length + 2} className="pt-3 pb-1 pl-2 text-[11px] uppercase tracking-wide text-muted-foreground font-semibold">Memo — excluded above</td></tr>
                <Line name="Transfers" row={data.transfers} indent />
                <Line name="Security deposits held" row={data.deposits} indent />
              </>
            )}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-muted-foreground">
        <b>NOI</b> excludes debt service and capital spend, so it measures the property rather than
        the financing — that's what makes cap rate comparable. <b>DSCR</b> is NOI ÷ debt service;
        lenders typically want 1.20x or better, and anything under that is flagged.
        <b> Principal</b> is equity you're building, not a cost. Transfers and deposits are excluded
        from every total above.
      </p>
    </div>
  );
}
