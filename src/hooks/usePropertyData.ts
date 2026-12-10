import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';

// Data layer for the Properties page: the properties themselves, their tenants,
// and the two attribution layers (payee rules + per-transaction overrides).
// All tables are owner-only via RLS, so a granted viewer simply gets empty lists.
// Requires docs/setup-properties.sql; degrades to empty data before it's run.

const db = () => supabase as any;
const num = (v: unknown): number | null => (v == null || v === '' ? null : Number(v));

export interface Property {
  id: string;
  name: string;
  address: string | null;
  status: 'active' | 'vacant' | 'sold';
  purchasePrice: number | null;
  purchaseDate: string | null;
  currentValue: number | null;
  targetRent: number | null;
  rentDueDay: number | null;
  mortgageAccountId: string | null;
  mortgageOriginal: number | null;
  mortgageBalance: number | null;
  mortgageRate: number | null;
  mortgagePayment: number | null;   // total monthly payment (P+I+escrow)
  mortgageEscrow: number | null;    // escrow portion (taxes + insurance)
  mortgageBalanceDate: string | null; // 'as of' date for mortgageBalance; payments after it amortize
  loanNumber: string | null;
  loanOriginationDate: string | null;
  loanMaturityDate: string | null;
  notes: string | null;
  sortOrder: number;
}

export interface TaxYear {
  propertyId: string;
  taxYear: number;
  mortgageInterest: number | null;
  propertyTax: number | null;
  insurance: number | null;
  landValue: number | null;
  daysRented: number | null;
  daysPersonal: number | null;
  notes: string | null;
}

export interface Tenant {
  id: string;
  propertyId: string;
  name: string;
  email: string | null;
  phone: string | null;
  leaseStart: string | null;
  leaseEnd: string | null;
  monthlyRent: number | null;
  deposit: number | null;
  isActive: boolean;
  notes: string | null;
}

export interface Attribution { propertyId: string | null; category: string | null }

// A payee rule. Several rows may share a merchantKey (one servicer, four
// mortgages); `amount` then says which property each payment belongs to.
export interface PropertyRule {
  merchantKey: string;      // lowercase SUBSTRING matched against payee + description
  propertyId: string;
  category: string | null;
  amount: number | null;
}

const mapProperty = (r: any): Property => ({
  id: r.id,
  name: r.name,
  address: r.address ?? null,
  status: r.status ?? 'active',
  purchasePrice: num(r.purchase_price),
  purchaseDate: r.purchase_date ?? null,
  currentValue: num(r.current_value),
  targetRent: num(r.target_rent),
  rentDueDay: r.rent_due_day ?? null,
  mortgageAccountId: r.mortgage_account_id ?? null,
  mortgageOriginal: num(r.mortgage_original),
  mortgageBalance: num(r.mortgage_balance),
  mortgageRate: num(r.mortgage_rate),
  mortgagePayment: num(r.mortgage_payment),
  mortgageEscrow: num(r.mortgage_escrow),
  mortgageBalanceDate: r.mortgage_balance_date ?? null,
  loanNumber: r.loan_number ?? null,
  loanOriginationDate: r.loan_origination_date ?? null,
  loanMaturityDate: r.loan_maturity_date ?? null,
  notes: r.notes ?? null,
  sortOrder: r.sort_order ?? 0,
});

const mapTenant = (r: any): Tenant => ({
  id: r.id,
  propertyId: r.property_id,
  name: r.name,
  email: r.email ?? null,
  phone: r.phone ?? null,
  leaseStart: r.lease_start ?? null,
  leaseEnd: r.lease_end ?? null,
  monthlyRent: num(r.monthly_rent),
  deposit: num(r.deposit),
  isActive: r.is_active ?? true,
  notes: r.notes ?? null,
});

const EMPTY_KEYS: string[] = [];
const EMPTY_TAX_YEARS = new Map<string, TaxYear>();

export function usePropertyData() {
  const { user } = useAuth();
  const qc = useQueryClient();

  const propertiesQuery = useQuery({
    queryKey: ['properties', 'list', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<Property[]> => {
      const { data, error } = await db().from('properties').select('*').order('sort_order').order('name');
      if (error) return [];
      return (data ?? []).map(mapProperty);
    },
  });

  const tenantsQuery = useQuery({
    queryKey: ['properties', 'tenants', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<Tenant[]> => {
      const { data, error } = await db().from('property_tenants').select('*').order('name');
      if (error) return [];
      return (data ?? []).map(mapTenant);
    },
  });

  // Payee rules. Several rows can share a merchant_key (one servicer paying four
  // mortgages); `amount` then disambiguates which property each payment is for.
  const rulesQuery = useQuery({
    queryKey: ['properties', 'rules', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<PropertyRule[]> => {
      const { data, error } = await db().from('property_rules').select('merchant_key, property_id, category, amount');
      // Don't swallow this: with no rules every transaction silently falls back
      // to "unassigned", which looks identical to having tagged nothing.
      if (error) { console.error('[properties] property_rules query failed:', error); throw error; }
      return (data ?? []).map((r: any) => ({
        merchantKey: (r.merchant_key ?? '').toLowerCase(),
        propertyId: r.property_id,
        category: r.category ?? null,
        amount: num(r.amount),
      }));
    },
  });

  // transaction id -> { propertyId (null = explicitly excluded), category }
  const overridesQuery = useQuery({
    queryKey: ['properties', 'overrides', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<Map<string, Attribution>> => {
      const { data, error } = await db().from('transaction_property').select('transaction_id, property_id, category');
      if (error) return new Map();
      return new Map((data ?? []).map((r: any) => [r.transaction_id, { propertyId: r.property_id ?? null, category: r.category ?? null }]));
    },
  });

  // Payee patterns the owner never wants to see in the inbox (Acorns, card
  // payments, groceries). Substring-matched like property_rules. Degrades to an
  // empty set if setup-ignored-payees.sql hasn't been run, but logs why — a
  // silent [] here is indistinguishable from "nothing ignored yet".
  const ignoredQuery = useQuery({
    queryKey: ['properties', 'ignored', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<string[]> => {
      const { data, error } = await db().from('property_ignored_payees').select('merchant_key');
      if (error) { console.error('[properties] property_ignored_payees query failed:', error); return []; }
      return (data ?? []).map((r: any) => (r.merchant_key ?? '').toLowerCase()).filter(Boolean);
    },
  });

  // Per-property, per-year figures that aren't in the bank feed (Form 1098
  // interest, escrow-paid tax/insurance, land value). Keyed `propertyId:year`.
  const taxYearsQuery = useQuery({
    queryKey: ['properties', 'taxYears', user?.id],
    enabled: !!user,
    queryFn: async (): Promise<Map<string, TaxYear>> => {
      const { data, error } = await db().from('property_tax_year').select('*');
      if (error) { console.error('[properties] property_tax_year query failed:', error); return new Map(); }
      return new Map((data ?? []).map((r: any) => [`${r.property_id}:${r.tax_year}`, {
        propertyId: r.property_id,
        taxYear: r.tax_year,
        mortgageInterest: num(r.mortgage_interest),
        propertyTax: num(r.property_tax),
        insurance: num(r.insurance),
        landValue: num(r.land_value),
        daysRented: r.days_rented ?? null,
        daysPersonal: r.days_personal ?? null,
        notes: r.notes ?? null,
      }]));
    },
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ['properties'] });

  const saveTaxYear = async (t: Partial<TaxYear> & { propertyId: string; taxYear: number }) => {
    if (!user) return;
    const { error } = await db().from('property_tax_year').upsert({
      user_id: user.id,
      property_id: t.propertyId,
      tax_year: t.taxYear,
      mortgage_interest: t.mortgageInterest ?? null,
      property_tax: t.propertyTax ?? null,
      insurance: t.insurance ?? null,
      land_value: t.landValue ?? null,
      days_rented: t.daysRented ?? null,
      days_personal: t.daysPersonal ?? null,
      notes: t.notes ?? null,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id,property_id,tax_year' });
    if (error) throw error;
    refresh();
  };

  const ignorePayee = async (merchantKey: string) => {
    const key = merchantKey.trim().toLowerCase();
    if (!user || !key) return;
    const { error } = await db()
      .from('property_ignored_payees')
      .upsert({ user_id: user.id, merchant_key: key }, { onConflict: 'user_id,merchant_key' });
    if (error) throw error;
    refresh();
  };

  const unignorePayee = async (merchantKey: string) => {
    if (!user) return;
    const { error } = await db()
      .from('property_ignored_payees')
      .delete()
      .eq('user_id', user.id)
      .eq('merchant_key', merchantKey.toLowerCase());
    if (error) throw error;
    refresh();
  };

  const saveProperty = async (p: Partial<Property> & { id?: string }) => {
    const row: Record<string, unknown> = {
      name: p.name,
      address: p.address || null,
      status: p.status ?? 'active',
      purchase_price: p.purchasePrice ?? null,
      purchase_date: p.purchaseDate || null,
      current_value: p.currentValue ?? null,
      target_rent: p.targetRent ?? null,
      rent_due_day: p.rentDueDay ?? null,
      mortgage_account_id: p.mortgageAccountId || null,
      mortgage_original: p.mortgageOriginal ?? null,
      mortgage_balance: p.mortgageBalance ?? null,
      mortgage_rate: p.mortgageRate ?? null,
      mortgage_payment: p.mortgagePayment ?? null,
      mortgage_escrow: p.mortgageEscrow ?? null,
      mortgage_balance_date: p.mortgageBalanceDate || null,
      loan_number: p.loanNumber || null,
      loan_origination_date: p.loanOriginationDate || null,
      loan_maturity_date: p.loanMaturityDate || null,
      notes: p.notes || null,
      sort_order: p.sortOrder ?? 0,
    };
    if (p.id) await db().from('properties').update(row).eq('id', p.id);
    else await db().from('properties').insert({ ...row, user_id: user?.id });
    refresh();
  };

  const deleteProperty = async (id: string) => {
    await db().from('properties').delete().eq('id', id);
    refresh();
  };

  const saveTenant = async (t: Partial<Tenant> & { id?: string; propertyId: string }) => {
    const row: Record<string, unknown> = {
      property_id: t.propertyId,
      name: t.name,
      email: t.email || null,
      phone: t.phone || null,
      lease_start: t.leaseStart || null,
      lease_end: t.leaseEnd || null,
      monthly_rent: t.monthlyRent ?? null,
      deposit: t.deposit ?? null,
      is_active: t.isActive ?? true,
      notes: t.notes || null,
    };
    if (t.id) await db().from('property_tenants').update(row).eq('id', t.id);
    else await db().from('property_tenants').insert({ ...row, user_id: user?.id });
    refresh();
  };

  const deleteTenant = async (id: string) => {
    await db().from('property_tenants').delete().eq('id', id);
    refresh();
  };

  // Tag a payee to a property — applies to all of its past & future transactions.
  // Replaces any existing rules for that payee (the UI assigns one property at a
  // time; multi-property/amount rules are seeded for shared payees).
  const setRule = async (merchantKey: string, propertyId: string, category?: string | null) => {
    if (!user || !merchantKey) return;
    const key = merchantKey.toLowerCase();
    await db().from('property_rules').delete().eq('user_id', user.id).eq('merchant_key', key);
    await db().from('property_rules').insert({
      user_id: user.id, merchant_key: key, property_id: propertyId,
      category: category ?? null, updated_at: new Date().toISOString(),
    });
    refresh();
  };

  const clearRule = async (merchantKey: string) => {
    if (!user) return;
    await db().from('property_rules').delete().eq('user_id', user.id).eq('merchant_key', merchantKey);
    refresh();
  };

  // Override one transaction (propertyId null = explicitly not a property cost).
  const setOverride = async (transactionId: string, propertyId: string | null, category?: string | null) => {
    if (!user) return;
    await db().from('transaction_property').upsert(
      { user_id: user.id, transaction_id: transactionId, property_id: propertyId, category: category ?? null, updated_at: new Date().toISOString() },
      { onConflict: 'user_id,transaction_id' },
    );
    refresh();
  };

  const clearOverride = async (transactionId: string) => {
    if (!user) return;
    await db().from('transaction_property').delete().eq('user_id', user.id).eq('transaction_id', transactionId);
    refresh();
  };

  return {
    properties: propertiesQuery.data ?? [],
    tenants: tenantsQuery.data ?? [],
    rules: rulesQuery.data ?? [],
    overrides: overridesQuery.data ?? new Map<string, Attribution>(),
    // Stable empty array: a fresh `[]` each render would invalidate every
    // useMemo downstream that depends on it.
    ignoredPayees: ignoredQuery.data ?? EMPTY_KEYS,
    ignorePayee,
    unignorePayee,
    loading: propertiesQuery.isLoading,
    rulesError: rulesQuery.error ? String((rulesQuery.error as any)?.message ?? rulesQuery.error) : null,
    refresh,
    saveProperty, deleteProperty,
    saveTenant, deleteTenant,
    setRule, clearRule,
    setOverride, clearOverride,
    taxYears: taxYearsQuery.data ?? EMPTY_TAX_YEARS,
    saveTaxYear,
  };
}
