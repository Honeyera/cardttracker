import { useCallback, useEffect, useRef, useState } from 'react';
import { usePlaidLink } from 'react-plaid-link';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Landmark, RefreshCw, Loader2, Settings2, Trash2, AlertTriangle, Link2 } from 'lucide-react';
import { toast } from 'sonner';

interface PlaidItem {
  item_id: string;
  institution_name: string | null;
  status: string;
  last_synced_at: string | null;
  last_error: string | null;
  created_at?: string | null;
  masks?: string[];
}

// supabase.functions.invoke reports a generic "non-2xx status code" on failure;
// the real message is in the function's JSON body (error.context is the Response).
async function fnError(data: any, error: any): Promise<string | null> {
  if (data?.error) return String(data.error);
  if (!error) return null;
  const ctx = (error as { context?: Response }).context;
  if (ctx && typeof ctx.json === 'function') {
    try { const b = await ctx.json(); if (b?.error) return String(b.error); } catch { /* fall through */ }
  }
  return (error as Error).message ?? 'Unknown error';
}

// "Connect bank" launches Plaid Link to add an institution; "Sync now" triggers
// an immediate pull; "Manage banks" lists connections and lets you remove one.
// Day-to-day syncing is automatic (daily pg_cron).
export function ConnectBank({ onSynced }: { onSynced?: () => void }) {
  const [linkToken, setLinkToken] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const [manageOpen, setManageOpen] = useState(false);
  const [items, setItems] = useState<PlaidItem[] | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState<string | null>(null);
  const [diag, setDiag] = useState<any[] | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [refreshingItem, setRefreshingItem] = useState<string | null>(null);
  // When set, the next Link success is a re-auth (update mode) of this item, not a
  // brand-new connection. A ref so the onSuccess closure always sees the latest.
  const reconnectRef = useRef<string | null>(null);

  const onSuccess = useCallback(
    async (public_token: string, metadata: any) => {
      const reconnectId = reconnectRef.current;
      reconnectRef.current = null;
      try {
        if (reconnectId) {
          // Update-mode re-auth: same item, token is valid again — just flip it
          // back to active and re-sync. No public-token exchange.
          const { data, error } = await supabase.functions.invoke('plaid-manage', {
            body: { action: 'reactivate', item_id: reconnectId },
          });
          if (error || data?.error) throw new Error(error?.message || data?.error);
          toast.success('Reconnected. Syncing…');
          await runSync();
          await loadItems();
        } else {
          const { data, error } = await supabase.functions.invoke('plaid-exchange', {
            body: { public_token, institution: metadata?.institution ?? null },
          });
          if (error || data?.error) throw new Error(error?.message || data?.error);
          toast.success(`Connected ${data.institution ?? 'bank'}. Syncing…`);
          await runSync();
        }
      } catch (e) {
        toast.error(`Could not finish: ${(e as Error).message}`);
      } finally {
        setLinkToken(null);
        setReconnecting(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // User closed Link (maybe after an error) — reset so buttons don't stay
  // spinning, and surface Plaid's actual error so failures aren't a black box.
  const onExit = useCallback((err: any, metadata: any) => {
    reconnectRef.current = null;
    setLinkToken(null);
    setReconnecting(null);
    if (err) {
      console.error('Plaid Link exit', err, metadata);
      const code = err.error_code ? ` [${err.error_code}]` : '';
      const inst = metadata?.institution?.name ? ` · ${metadata.institution.name}` : '';
      toast.error(`Plaid: ${err.display_message || err.error_message || 'Link closed with an error'}${code}${inst}`);
    }
  }, []);

  const { open, ready, error: linkError } = usePlaidLink({ token: linkToken ?? '', onSuccess, onExit });

  useEffect(() => {
    if (linkToken && ready) open();
  }, [linkToken, ready, open]);

  useEffect(() => {
    if (linkError) {
      toast.error(`Plaid Link error: ${linkError.message}`);
      setLinkToken(null);
    }
  }, [linkError]);

  const connect = async () => {
    setPreparing(true);
    try {
      const { data, error } = await supabase.functions.invoke('plaid-link-token', { body: {} });
      const em = await fnError(data, error);
      if (em) throw new Error(em);
      setLinkToken(data.link_token);
    } catch (e) {
      toast.error(`Could not start Plaid: ${(e as Error).message}`);
    } finally {
      setPreparing(false);
    }
  };

  // Re-authenticate an existing connection in place (Plaid Link update mode) —
  // no removal, no lost history. Used for banks flagged "Needs reconnect".
  const reconnect = async (item: PlaidItem) => {
    setReconnecting(item.item_id);
    try {
      const { data, error } = await supabase.functions.invoke('plaid-link-token', { body: { item_id: item.item_id } });
      const em = await fnError(data, error);
      if (em) throw new Error(em);
      reconnectRef.current = item.item_id;
      // Close the (modal) banks dialog FIRST. Radix traps focus and puts
      // pointer-events:none on the body, so Plaid Link — which mounts outside
      // the dialog — renders but can't be clicked.
      setManageOpen(false);
      setLinkToken(data.link_token); // opens Link in update mode (via the effect)
    } catch (e) {
      toast.error(`Could not start reconnect: ${(e as Error).message}`);
      setReconnecting(null);
    }
  };

  const runSync = async () => {
    setSyncing(true);
    try {
      const { data, error } = await supabase.functions.invoke('plaid-sync', { body: {} });
      const em = await fnError(data, error);
      if (em) throw new Error(em);
      const summary = data.summary ?? [];
      const txns = summary.reduce((n: number, s: any) => n + (s.transactions ?? 0), 0);
      // plaid-sync reports per-item failures in summary[].error and keeps going,
      // so a bank can be broken for days while the toast still says "Synced".
      const failed = summary.filter((s: any) => s.error);
      if (failed.length) {
        toast.error(`${failed.length} bank(s) failed to sync`, {
          description: failed.map((s: any) => `${s.institution ?? s.item_id}: ${s.error}`).join('\n'),
          duration: 15000,
        });
      } else {
        toast.success(`Synced ${data.items ?? 0} bank(s), ${txns} transactions.`);
      }
      onSynced?.();
    } catch (e) {
      toast.error(`Sync failed: ${(e as Error).message}`);
    } finally {
      setSyncing(false);
    }
  };

  // Plaid's own view of each item. plaid_items.last_synced_at only records when
  // WE called Plaid; it says nothing about when Plaid last pulled from the bank.
  const runDiagnose = async () => {
    setDiagLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke('plaid-manage', { body: { action: 'diagnose' } });
      const em = await fnError(data, error);
      if (em) throw new Error(em);
      setDiag(data.items ?? []);
    } catch (e) {
      toast.error(`Diagnose failed: ${(e as Error).message}`);
    } finally {
      setDiagLoading(false);
    }
  };

  // Ask Plaid to go pull from the bank now; it fetches in the background and
  // fires a webhook when the data lands, so this returns before anything arrives.
  const forceRefresh = async (itemId: string, name?: string | null) => {
    setRefreshingItem(itemId);
    try {
      const { data, error } = await supabase.functions.invoke('plaid-manage', {
        body: { action: 'refresh', item_id: itemId },
      });
      const em = await fnError(data, error);
      if (em) throw new Error(em);
      toast.success(`Asked Plaid to refresh ${name ?? 'this bank'}`, {
        description: 'Plaid fetches in the background — re-check feed health in a few minutes, then Sync.',
        duration: 10000,
      });
    } catch (e) {
      toast.error(`Refresh failed: ${(e as Error).message}`);
    } finally {
      setRefreshingItem(null);
    }
  };

  const loadItems = async () => {
    setItems(null);
    try {
      const { data, error } = await supabase.functions.invoke('plaid-manage', { body: { action: 'list' } });
      if (error || data?.error) throw new Error(error?.message || data?.error);
      setItems(data.items ?? []);
    } catch (e) {
      toast.error(`Could not load banks: ${(e as Error).message}`);
      setItems([]);
    }
  };

  const removeItem = async (item: PlaidItem) => {
    const label = item.institution_name ?? 'this bank';
    if (!confirm(`Remove ${label}? This disconnects it and deletes its synced accounts, cards, and transactions.`)) return;
    setRemoving(item.item_id);
    try {
      const { data, error } = await supabase.functions.invoke('plaid-manage', {
        body: { action: 'remove', item_id: item.item_id },
      });
      if (error || data?.error) throw new Error(error?.message || data?.error);
      toast.success(`Removed ${label}.`);
      await loadItems();
      onSynced?.();
    } catch (e) {
      toast.error(`Could not remove: ${(e as Error).message}`);
    } finally {
      setRemoving(null);
    }
  };

  return (
    <div className="flex items-center gap-2">
      <Button size="sm" variant="outline" onClick={connect} disabled={preparing}>
        {preparing ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Landmark className="w-4 h-4 mr-1" />}
        Connect bank
      </Button>
      <Button size="sm" variant="outline" onClick={runSync} disabled={syncing}>
        {syncing ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <RefreshCw className="w-4 h-4 mr-1" />}
        Sync now
      </Button>

      <Dialog open={manageOpen} onOpenChange={(o) => { setManageOpen(o); if (o) loadItems(); }}>
        <DialogTrigger asChild>
          <Button size="sm" variant="outline">
            <Settings2 className="w-4 h-4 mr-1" />
            Manage banks
          </Button>
        </DialogTrigger>
        {/* Fixed header, scrolling body: with 7 banks the dialog grew past the
            viewport and anything below the list (the feed-health panel) was
            clipped off-screen with no way to reach it. */}
        <DialogContent className="max-w-lg max-h-[90vh] flex flex-col">
          <DialogHeader className="shrink-0">
            <DialogTitle>Connected banks</DialogTitle>
          </DialogHeader>
          <div className="flex-1 min-h-0 overflow-y-auto -mx-1 px-1">
          {items === null ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin text-primary" />
            </div>
          ) : items.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">
              No banks connected yet. Use “Connect bank” to add one.
            </p>
          ) : (
            <div className="space-y-2">
              {items.map((it) => (
                <div key={it.item_id} className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
                  <div className="min-w-0">
                    <p className="font-medium truncate">{it.institution_name ?? 'Bank'}</p>
                    {it.masks && it.masks.length > 0 && (
                      <p className="text-xs text-muted-foreground truncate">Cards: {it.masks.join(', ')}</p>
                    )}
                    {it.created_at && (
                      <p className="text-xs text-muted-foreground">Added {new Date(it.created_at).toLocaleString()}</p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      {it.status === 'needs_reauth' ? (
                        <span className="text-destructive inline-flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3" /> Needs reconnect
                        </span>
                      ) : it.last_synced_at ? (
                        `Synced ${new Date(it.last_synced_at).toLocaleString()}`
                      ) : (
                        'Not synced yet'
                      )}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {/* Always offered, not just on needs_reauth: a feed can go
                        stale while Plaid still reports the item healthy, and
                        re-authenticating is what clears it. */}
                    {(
                      <Button
                        size="sm"
                        variant={it.status === 'needs_reauth' ? 'default' : 'outline'}
                        onClick={() => reconnect(it)}
                        disabled={reconnecting === it.item_id || linkToken != null}
                      >
                        {reconnecting === it.item_id
                          ? <Loader2 className="w-4 h-4 animate-spin" />
                          : <><Link2 className="w-4 h-4 mr-1" />Reconnect</>}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="px-2"
                      title="Ask Plaid to pull from this bank now"
                      onClick={() => forceRefresh(it.item_id, it.institution_name)}
                      disabled={refreshingItem === it.item_id}
                    >
                      {refreshingItem === it.item_id
                        ? <Loader2 className="w-4 h-4 animate-spin" />
                        : <RefreshCw className="w-4 h-4" />}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive hover:text-destructive"
                      onClick={() => removeItem(it)}
                      disabled={removing === it.item_id}
                    >
                      {removing === it.item_id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="mt-3 pt-3 border-t border-border">
            <Button size="sm" variant="outline" onClick={runDiagnose} disabled={diagLoading}>
              {diagLoading ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : null}
              Check feed health
            </Button>
            {diag && (
              <div className="mt-3 space-y-2 max-h-64 overflow-y-auto">
                {diag.map((d) => {
                  const stale = d.plaid_last_successful_update
                    && (Date.now() - new Date(d.plaid_last_successful_update).getTime()) > 36 * 3600 * 1000;
                  return (
                    <div key={d.item_id} className="rounded-lg border border-border p-2.5 text-xs">
                      <p className="font-medium flex items-center gap-1.5">
                        {d.institution_name ?? 'Bank'}
                        {stale && <span className="text-destructive inline-flex items-center gap-1"><AlertTriangle className="w-3 h-3" />stale</span>}
                      </p>
                      <p className="text-muted-foreground">
                        Plaid last got data:{' '}
                        <span className={stale ? 'text-destructive font-medium' : ''}>
                          {d.plaid_last_successful_update ? new Date(d.plaid_last_successful_update).toLocaleString() : '—'}
                        </span>
                      </p>
                      {d.plaid_last_failed_update && (
                        <p className="text-muted-foreground">Last failed: {new Date(d.plaid_last_failed_update).toLocaleString()}</p>
                      )}
                      {d.consent_expires_at && (
                        <p className="text-muted-foreground">Consent expires: {new Date(d.consent_expires_at).toLocaleString()}</p>
                      )}
                      {d.plaid_error && <p className="text-destructive">Error: {d.plaid_error}</p>}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
