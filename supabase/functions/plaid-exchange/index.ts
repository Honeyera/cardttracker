// Exchanges a Plaid Link public_token for a long-lived access_token and stores
// the connection in plaid_items. Called right after the user finishes Plaid Link.
//
// Body: { public_token: "...", institution: { name, institution_id } }
// Auth: valid Supabase JWT (checked in-code).
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders, json, plaid, OWNER_USER_ID } from "../_shared/plaid.ts";

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const authHeader = req.headers.get("Authorization") ?? "";
    const anon = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: userData, error: userErr } = await anon.auth.getUser();
    if (userErr || !userData?.user) return json({ error: "Unauthorized" }, 401);

    const body = await req.json().catch(() => ({}));
    if (!body.public_token) return json({ error: "public_token required" }, 400);

    const ex = await plaid("/item/public_token/exchange", { public_token: body.public_token });
    const access_token = ex.access_token as string;
    const item_id = ex.item_id as string;

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false },
    });

    // Ownership is fixed to the household owner so all data lands in one place
    // regardless of which household member linked the bank.
    const { error } = await admin.from("plaid_items").upsert(
      {
        user_id: OWNER_USER_ID,
        item_id,
        access_token,
        institution_name: body.institution?.name ?? null,
        institution_id: body.institution?.institution_id ?? null,
        status: "active",
        updated_at: new Date().toISOString(),
      },
      { onConflict: "item_id" },
    );
    if (error) return json({ error: error.message }, 400);

    // Re-link handling — NEVER destructive. Banks (esp. Amex) only share the
    // accounts ticked on their consent screen, so a re-link routinely carries a
    // SUBSET of the login's cards. A card absent from the new link is therefore
    // "not shared this time", not "closed": leave its row (and transactions,
    // points, snapshots) completely untouched — it just goes stale until shared
    // again. Cards that ARE in the new link re-attach to their existing rows by
    // card number, so row UUIDs (and everything hanging off them) survive.
    const removedOld: string[] = [];
    try {
      const newAccts = await plaid("/accounts/get", { access_token });
      const linkAccounts: any[] = newAccts.accounts ?? [];

      // 1) Re-attach: for each shared account, find the ONE existing row with
      //    the same last-4 and re-point it to this link's Plaid id. Covers both
      //    normal re-links and rows orphaned by earlier partial links. The old
      //    transactions are cleared because this item re-pulls the history
      //    under new Plaid transaction ids (they would duplicate).
      for (const a of linkAccounts) {
        if (!a.mask) continue;
        const isCredit = a.type === "credit";
        const table = isCredit ? "credit_cards" : "accounts";
        const col = isCredit ? "finance_external_account_id" : "external_id";
        const { data: rows } = await admin.from(table).select(`id, last_four, ${col}`).eq("last_four", a.mask);
        if ((rows ?? []).some((r: any) => r[col] === a.account_id)) continue; // already attached
        const candidates = (rows ?? []).filter((r: any) => r[col] !== a.account_id);
        if (candidates.length !== 1) continue; // ambiguous or new card — let the sync insert it
        const upd = await admin.from(table).update({ [col]: a.account_id }).eq("id", candidates[0].id);
        if (upd.error) continue;
        await admin.from("transactions").delete().eq(isCredit ? "credit_card_id" : "account_id", candidates[0].id);
      }

      // 2) Retire superseded CONNECTIONS (any other item sharing a card with
      //    this link) — only the plaid_items record and the Plaid-side item are
      //    removed; no data rows are ever deleted here.
      const newMasks = new Set(linkAccounts.map((a: any) => a.mask).filter(Boolean));
      const { data: others } = await admin
        .from("plaid_items")
        .select("item_id, access_token")
        .neq("item_id", item_id)
        .eq("status", "active");
      for (const other of others ?? []) {
        try {
          const oa = await plaid("/accounts/get", { access_token: other.access_token });
          if (!(oa.accounts ?? []).some((x: any) => x.mask && newMasks.has(x.mask))) continue;
        } catch (_) {
          continue; // can't read old item; leave it alone
        }
        try { await plaid("/item/remove", { access_token: other.access_token }); } catch (_) {}
        await admin.from("plaid_items").delete().eq("item_id", other.item_id);
        removedOld.push(other.item_id);
      }
    } catch (_) { /* best-effort; never block the link */ }

    return json({ ok: true, item_id, institution: body.institution?.name ?? null, replaced: removedOld });
  } catch (error) {
    console.error("plaid-exchange error:", error);
    return json({ error: String((error as Error)?.message ?? error) }, 500);
  }
});
