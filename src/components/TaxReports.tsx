import { useMemo, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { Download, FileText, Users, Building2, AlertTriangle } from 'lucide-react';
import CashFlowStatement from '@/components/CashFlowStatement';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { FinanceTransaction } from '@/hooks/useFinanceData';
import { Property, TaxYear } from '@/hooks/usePropertyData';
import { CatKey, catLabel, isRentIn, isMoneyOut, merchantKey } from '@/utils/propertyFinance';

const fmt = (n: number) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const fmt2 = (n: number) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });

// Residential rental real estate. Land is not depreciable.
const RECOVERY_YEARS = 27.5;
// 1099-NEC threshold for payments made after 2025-12-31 (OBBBA, PL 119-21).
// Was $600 through tax year 2025.
const NEC_THRESHOLD = 2000;

// Schedule E (Form 1040) Part I. Our categories -> the IRS line they belong on.
// capex / security_deposit / transfers are deliberately absent: a capital
// improvement is depreciated rather than deducted, a deposit is a liability,
// and a transfer is the owner's own money.
const SCHEDULE_E: { line: number; label: string; cats: CatKey[] }[] = [
  { line: 7, label: 'Cleaning and maintenance', cats: ['cleaning', 'maintenance', 'landscaping', 'snow', 'pest', 'pool_spa'] },
  { line: 9, label: 'Insurance', cats: ['insurance'] },
  { line: 10, label: 'Legal and other professional fees', cats: ['legal'] },
  { line: 11, label: 'Management fees', cats: ['management'] },
  { line: 14, label: 'Repairs', cats: ['repairs', 'plumbing', 'electrical', 'hvac', 'appliance', 'roof', 'doors_windows', 'painting', 'security_locks', 'labor', 'permits'] },
  { line: 15, label: 'Supplies', cats: ['supplies', 'consumables'] },
  { line: 16, label: 'Taxes', cats: ['tax'] },
  { line: 17, label: 'Utilities', cats: ['utilities'] },
  { line: 19, label: 'Other (HOA, admin)', cats: ['hoa', 'other'] },
];

// Categories that plausibly represent SERVICES by an unincorporated vendor.
// Utilities, insurance, HOA and tax authorities are corporations/government and
// are exempt from 1099 reporting, so flagging them would only create noise.
const SERVICE_CATS = new Set<CatKey>([
  'cleaning', 'maintenance', 'landscaping', 'snow', 'pest', 'pool_spa', 'repairs',
  'plumbing', 'electrical', 'hvac', 'appliance', 'roof', 'doors_windows', 'painting',
  'security_locks', 'labor', 'permits', 'management', 'legal', 'capex',
]);

type Row = { txn: FinanceTransaction; propertyId?: string | null; category: CatKey };

export default function TaxReports({ properties, rows, taxYears, onSaveTaxYear, onClose }: {
  properties: Property[];
  rows: Row[];
  taxYears: Map<string, TaxYear>;
  onSaveTaxYear: (t: Partial<TaxYear> & { propertyId: string; taxYear: number }) => Promise<void>;
  onClose: () => void;
}) {
  const years = useMemo(() => {
    const set = new Set<number>();
    for (const r of rows) set.add(Number(r.txn.date.slice(0, 4)));
    const list = [...set].filter(Boolean).sort((a, b) => b - a);
    return list.length ? list : [new Date().getFullYear()];
  }, [rows]);

  const [year, setYear] = useState<number>(years[0]);
  const [tab, setTab] = useState<'cashflow' | 'schedule-e' | 'vendors' | 'inputs'>('cashflow');

  // Cash basis: a transaction counts in the year it was PAID or RECEIVED, so
  // this keys off txn.date, never rentMonth (which shifts late-month rent into
  // the following month for rent-roll purposes).
  const inYear = useMemo(
    () => rows.filter((r) => r.txn.date.slice(0, 4) === String(year)),
    [rows, year],
  );

  const active = useMemo(() => properties.filter((p) => p.status !== 'sold'), [properties]);
  const ty = (pid: string) => taxYears.get(`${pid}:${year}`);

  // --- Schedule E per property -------------------------------------------
  const scheduleE = useMemo(() => active.map((p) => {
    const mine = inYear.filter((r) => r.propertyId === p.id);
    const sum = (cats: CatKey[]) => mine
      .filter((r) => isMoneyOut(r.txn) && cats.includes(r.category))
      .reduce((s, r) => s + r.txn.amount, 0);

    const rents = mine.filter((r) => isRentIn(r.txn) || r.txn.type === 'refund')
      .reduce((s, r) => s + r.txn.amount, 0);

    const t = ty(p.id);
    const lines = SCHEDULE_E.map((l) => {
      let amount = sum(l.cats);
      // Escrow pays these, so they never appear as their own transactions.
      if (l.line === 16 && t?.propertyTax != null) amount += t.propertyTax;
      if (l.line === 9 && t?.insurance != null) amount += t.insurance;
      return { ...l, amount };
    });

    // Line 12. Estimated from the payment split until Form 1098 is entered.
    const mortgagePayments = mine.filter((r) => r.category === 'mortgage' && isMoneyOut(r.txn));
    const paidOnMortgage = mortgagePayments.reduce((s, r) => s + r.txn.amount, 0);
    const escrowYear = (p.mortgageEscrow ?? 0) * mortgagePayments.length;
    const rate = (p.mortgageRate ?? 0) / 100;
    const estInterest = rate > 0 && p.mortgageBalance
      ? Math.min(Math.max(paidOnMortgage - escrowYear, 0), p.mortgageBalance * rate)
      : Math.max(paidOnMortgage - escrowYear, 0);
    const interest = t?.mortgageInterest ?? estInterest;

    // Line 18. Mid-month convention in the year placed in service.
    const basis = p.purchasePrice != null && t?.landValue != null
      ? Math.max(p.purchasePrice - t.landValue, 0) : null;
    let depreciation = 0;
    if (basis != null && basis > 0) {
      const annual = basis / RECOVERY_YEARS;
      const inService = p.purchaseDate ? parseISO(p.purchaseDate) : null;
      if (inService && inService.getFullYear() === year) {
        depreciation = annual * ((12 - inService.getMonth() - 0.5) / 12);
      } else if (!inService || inService.getFullYear() < year) {
        depreciation = annual;
      }
    }

    const expenses = lines.reduce((s, l) => s + l.amount, 0) + interest + depreciation;
    const capex = mine.filter((r) => r.category === 'capex').reduce((s, r) => s + r.txn.amount, 0);

    return {
      property: p, rents, lines, interest, depreciation, expenses,
      net: rents - expenses, capex, basis,
      estimatedInterest: t?.mortgageInterest == null,
      missingEscrow: t?.propertyTax == null || t?.insurance == null,
      missingLand: t?.landValue == null,
      daysRented: t?.daysRented ?? null,
    };
  }), [active, inYear, taxYears, year]);

  const portfolio = useMemo(() => ({
    rents: scheduleE.reduce((s, r) => s + r.rents, 0),
    expenses: scheduleE.reduce((s, r) => s + r.expenses, 0),
    net: scheduleE.reduce((s, r) => s + r.net, 0),
    depreciation: scheduleE.reduce((s, r) => s + r.depreciation, 0),
    interest: scheduleE.reduce((s, r) => s + r.interest, 0),
  }), [scheduleE]);

  // --- 1099-NEC candidates -------------------------------------------------
  const vendors = useMemo(() => {
    const m = new Map<string, { key: string; label: string; total: number; count: number; cats: Set<CatKey>; props: Set<string> }>();
    for (const r of inYear) {
      if (!isMoneyOut(r.txn) || !SERVICE_CATS.has(r.category)) continue;
      const key = merchantKey(r.txn);
      if (!key) continue;
      const e = m.get(key) ?? { key, label: r.txn.merchantName || r.txn.description || key, total: 0, count: 0, cats: new Set<CatKey>(), props: new Set<string>() };
      e.total += r.txn.amount;
      e.count += 1;
      e.cats.add(r.category);
      if (typeof r.propertyId === 'string') e.props.add(r.propertyId);
      m.set(key, e);
    }
    return [...m.values()].filter((v) => v.total >= NEC_THRESHOLD).sort((a, b) => b.total - a.total);
  }, [inYear]);

  const nameOf = (id: string) => properties.find((p) => p.id === id)?.name ?? '—';

  const exportScheduleE = () => {
    const head = ['Property', 'Schedule E line', 'Description', 'Amount'];
    const out: string[][] = [];
    for (const r of scheduleE) {
      out.push([r.property.name, '3', 'Rents received', r.rents.toFixed(2)]);
      for (const l of r.lines) if (l.amount) out.push([r.property.name, String(l.line), l.label, l.amount.toFixed(2)]);
      if (r.interest) out.push([r.property.name, '12', `Mortgage interest${r.estimatedInterest ? ' (ESTIMATE - replace with Form 1098)' : ''}`, r.interest.toFixed(2)]);
      if (r.depreciation) out.push([r.property.name, '18', 'Depreciation', r.depreciation.toFixed(2)]);
      out.push([r.property.name, '', 'Net', r.net.toFixed(2)]);
      if (r.capex) out.push([r.property.name, '', 'Capital improvements (NOT deducted - add to basis)', r.capex.toFixed(2)]);
    }
    download(`schedule-e-${year}.csv`, [head, ...out]);
  };

  const exportVendors = () => {
    download(`1099-candidates-${year}.csv`, [
      ['Payee', 'Total paid', 'Payments', 'Categories', 'Properties', 'W-9 on file?', 'Incorporated?'],
      ...vendors.map((v) => [
        v.label, v.total.toFixed(2), String(v.count),
        [...v.cats].map(catLabel).join(' / '),
        [...v.props].map(nameOf).join(' / '), '', '',
      ]),
    ]);
  };

  const download = (name: string, rowsOut: string[][]) => {
    const csv = rowsOut.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    URL.revokeObjectURL(url);
  };

  const warnings = scheduleE.filter((r) => r.estimatedInterest || r.missingEscrow || r.missingLand);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-6xl max-h-[92vh] flex flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <FileText className="w-5 h-5 text-primary" /> Reports
          </DialogTitle>
          <DialogDescription>
            Monthly cash flow, Schedule E (Form 1040) worksheet, 1099-NEC candidates and depreciation.
            Tax figures are a starting point for your CPA, not filed tax advice.
          </DialogDescription>
        </DialogHeader>

        <div className="shrink-0 flex items-center justify-between gap-3 flex-wrap">
          <div className="inline-flex items-center gap-1 rounded-xl bg-muted p-1">
            {([['cashflow', 'Cash flow'], ['schedule-e', 'Schedule E'], ['vendors', '1099 vendors'], ['inputs', 'Tax inputs']] as const).map(([k, label]) => (
              <button key={k} type="button" onClick={() => setTab(k)}
                className={cn('px-3 h-8 rounded-lg text-sm font-medium transition-colors',
                  tab === k ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                {label}
              </button>
            ))}
          </div>
          <div className={cn('inline-flex items-center gap-1 rounded-xl bg-muted p-1', tab === 'cashflow' && 'hidden')}>
            {years.slice(0, 4).map((y) => (
              <button key={y} type="button" onClick={() => setYear(y)}
                className={cn('px-3 h-8 rounded-lg text-sm font-medium transition-colors',
                  year === y ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                {y}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto mt-3 -mx-1 px-1 space-y-4">
          {tab === 'cashflow' && <CashFlowStatement properties={properties} rows={rows} />}

          {tab === 'schedule-e' && (
            <>
              {warnings.length > 0 && (
                <div className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">
                  <p className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-warning" /> Incomplete — these numbers are low
                  </p>
                  <ul className="mt-1.5 space-y-0.5 text-xs text-muted-foreground list-disc pl-5">
                    {scheduleE.some((r) => r.estimatedInterest) && (
                      <li><b>Mortgage interest is estimated.</b> Enter Form 1098 box 1 under “Tax inputs”.</li>
                    )}
                    {scheduleE.some((r) => r.missingEscrow) && (
                      <li><b>Property tax and insurance are missing.</b> Escrow pays these, so they never appear
                        as transactions — take them from the annual escrow statement.</li>
                    )}
                    {scheduleE.some((r) => r.missingLand) && (
                      <li><b>No depreciation.</b> Usually the largest deduction. Enter the land value
                        (your CPA takes the split from the county assessment).</li>
                    )}
                  </ul>
                </div>
              )}

              <div className="flex items-center justify-between">
                <p className="text-sm text-muted-foreground">
                  {fmt(portfolio.rents)} rents · {fmt(portfolio.expenses)} expenses ·{' '}
                  <span className={portfolio.net >= 0 ? 'text-success font-medium' : 'text-destructive font-medium'}>
                    {fmt(portfolio.net)} net
                  </span>
                </p>
                <Button size="sm" variant="outline" onClick={exportScheduleE}>
                  <Download className="w-4 h-4 mr-1" /> CSV
                </Button>
              </div>

              {scheduleE.map((r) => (
                <div key={r.property.id} className="rounded-xl border border-border p-4">
                  <p className="font-semibold">{r.property.name}</p>
                  <p className="text-xs text-muted-foreground mb-2">{r.property.address}</p>
                  <table className="w-full text-sm">
                    <tbody>
                      <tr className="border-b border-border/60">
                        <td className="py-1 text-muted-foreground w-10">3</td>
                        <td className="py-1">Rents received</td>
                        <td className="py-1 text-right font-semibold tabular-nums text-success">{fmt2(r.rents)}</td>
                      </tr>
                      {r.lines.filter((l) => l.amount > 0).map((l) => (
                        <tr key={l.line} className="border-b border-border/60">
                          <td className="py-1 text-muted-foreground">{l.line}</td>
                          <td className="py-1">{l.label}</td>
                          <td className="py-1 text-right tabular-nums">{fmt2(l.amount)}</td>
                        </tr>
                      ))}
                      {r.interest > 0 && (
                        <tr className="border-b border-border/60">
                          <td className="py-1 text-muted-foreground">12</td>
                          <td className="py-1">
                            Mortgage interest
                            {r.estimatedInterest && <span className="ml-1.5 text-[11px] text-warning font-medium">estimate</span>}
                          </td>
                          <td className="py-1 text-right tabular-nums">{fmt2(r.interest)}</td>
                        </tr>
                      )}
                      <tr className="border-b border-border/60">
                        <td className="py-1 text-muted-foreground">18</td>
                        <td className="py-1">
                          Depreciation
                          {r.missingLand && <span className="ml-1.5 text-[11px] text-warning font-medium">needs land value</span>}
                        </td>
                        <td className="py-1 text-right tabular-nums">{r.depreciation ? fmt2(r.depreciation) : '—'}</td>
                      </tr>
                      <tr>
                        <td />
                        <td className="py-1.5 font-semibold">Net income or loss</td>
                        <td className={cn('py-1.5 text-right font-bold tabular-nums', r.net >= 0 ? 'text-success' : 'text-destructive')}>
                          {fmt2(r.net)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                  {r.capex > 0 && (
                    <p className="text-xs text-muted-foreground mt-2 pt-2 border-t border-border">
                      <b>{fmt2(r.capex)}</b> of capital improvements is <b>not</b> deducted above — it's added to
                      the depreciation basis and written off over time.
                    </p>
                  )}
                </div>
              ))}
            </>
          )}

          {tab === 'vendors' && (
            <>
              <div className="rounded-xl border border-border p-3 text-xs text-muted-foreground">
                Payees you paid <b>{fmt(NEC_THRESHOLD)}+</b> for services in {year}. That threshold rose from
                $600 for payments made after 31 Dec 2025, and it's assessed on the <b>annual total per payee</b>,
                not per invoice. <b>Form 1099-NEC is due 1 Feb {year + 1}</b>, and you need a <b>W-9</b> from each.
                Corporations are exempt — utilities, insurers, HOAs and tax authorities are excluded here already,
                but verify the rest.
              </div>
              <div className="flex items-center justify-between">
                <p className="text-sm text-muted-foreground">
                  {vendors.length} payee{vendors.length === 1 ? '' : 's'} over the threshold
                </p>
                {vendors.length > 0 && (
                  <Button size="sm" variant="outline" onClick={exportVendors}>
                    <Download className="w-4 h-4 mr-1" /> CSV
                  </Button>
                )}
              </div>
              {vendors.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">
                  No service payee reached {fmt(NEC_THRESHOLD)} in {year}. Nothing to file.
                </p>
              ) : vendors.map((v) => (
                <div key={v.key} className="rounded-xl border border-border p-3 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium truncate flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5 text-primary shrink-0" />{v.label}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {v.count} payment{v.count === 1 ? '' : 's'} · {[...v.cats].map(catLabel).join(', ')}
                    </p>
                    {v.props.size > 0 && (
                      <p className="text-xs text-muted-foreground truncate">{[...v.props].map(nameOf).join(', ')}</p>
                    )}
                  </div>
                  <span className="font-semibold tabular-nums shrink-0">{fmt2(v.total)}</span>
                </div>
              ))}
            </>
          )}

          {tab === 'inputs' && (
            <>
              <div className="rounded-xl border border-border p-3 text-xs text-muted-foreground">
                These three can't be derived from the bank feed. <b>Form 1098 box 1</b> gives mortgage interest;
                the <b>annual escrow statement</b> gives the tax and insurance actually disbursed; the
                <b> land value</b> comes from the county assessment ratio and decides depreciation.
              </div>
              {active.map((p) => (
                <TaxInputRow key={p.id} property={p} year={year} value={ty(p.id)} onSave={onSaveTaxYear} />
              ))}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function TaxInputRow({ property, year, value, onSave }: {
  property: Property; year: number; value?: TaxYear;
  onSave: (t: Partial<TaxYear> & { propertyId: string; taxYear: number }) => Promise<void>;
}) {
  const [f, setF] = useState({
    mortgageInterest: value?.mortgageInterest?.toString() ?? '',
    propertyTax: value?.propertyTax?.toString() ?? '',
    insurance: value?.insurance?.toString() ?? '',
    landValue: value?.landValue?.toString() ?? '',
    daysRented: value?.daysRented?.toString() ?? '',
  });
  const [saving, setSaving] = useState(false);
  const n = (v: string) => (v.trim() === '' ? null : Number(v));

  const save = async () => {
    setSaving(true);
    try {
      await onSave({
        propertyId: property.id, taxYear: year,
        mortgageInterest: n(f.mortgageInterest), propertyTax: n(f.propertyTax),
        insurance: n(f.insurance), landValue: n(f.landValue),
        daysRented: f.daysRented.trim() === '' ? null : Number(f.daysRented),
      });
    } finally { setSaving(false); }
  };

  const field = (k: keyof typeof f, label: string, hint?: string) => (
    <div>
      <label className="text-[11px] text-muted-foreground block mb-0.5">{label}</label>
      <Input value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })}
        inputMode="decimal" placeholder={hint} className="h-8 text-sm" />
    </div>
  );

  return (
    <div className="rounded-xl border border-border p-3">
      <p className="font-medium text-sm mb-2 flex items-center gap-1.5">
        <Building2 className="w-3.5 h-3.5 text-primary" />{property.name}
        <span className="text-xs text-muted-foreground font-normal">· {year}</span>
      </p>
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {field('mortgageInterest', 'Interest (1098)')}
        {field('propertyTax', 'Property tax')}
        {field('insurance', 'Insurance')}
        {field('landValue', 'Land value', property.purchasePrice ? `of ${fmt(property.purchasePrice)}` : undefined)}
        {field('daysRented', 'Days rented', '365')}
      </div>
      <Button size="sm" className="mt-2 h-7 text-xs" onClick={save} disabled={saving}>
        {saving ? 'Saving…' : 'Save'}
      </Button>
    </div>
  );
}
