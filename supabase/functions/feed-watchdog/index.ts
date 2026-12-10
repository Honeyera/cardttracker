// Daily stale-bank-feed alert.
//
// Why this exists: a Plaid item can stop delivering while EVERYTHING looks
// healthy — status stays "active", last_error stays NULL, and
// /transactions/sync keeps returning 200 with zero transactions. TD Bank went
// dark from 2026-12-03 to 2026-12-10 and nothing surfaced it.
//
// plaid_items.last_synced_at only records when WE called Plaid. The figure that
// matters is Plaid's own status.transactions.last_successful_update, which is
// only visible via /item/get — so this checks that per item and emails when any
// bank hasn't delivered in STALE_HOURS.
//
// Auth: verify_jwt off (cron caller) — requires the shared CRON_SECRET header.
// Secrets used (all already set for attention-alert):
//   CRON_SECRET, RESEND_API_KEY, ALERT_EMAIL_RECIPIENTS,
//   PLAID_CLIENT_ID / PLAID_SECRET / PLAID_ENV (via _shared/plaid.ts)
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { plaid } from "../_shared/plaid.ts";

// A healthy feed updates several times a day. 36h clears a normal quiet night
// plus one missed cycle, so this only fires on a genuine outage.
const STALE_HOURS = 36;

const hoursSince = (iso: string | null) =>
  iso == null ? null : (Date.now() - new Date(iso).getTime()) / 3_600_000;

serve(async (req) => {
  const secret = Deno.env.get("CRON_SECRET");
  if (!secret || req.headers.get("x-cron-secret") !== secret) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
  }

  try {
    const db = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { data: items, error } = await db
      .from("plaid_items")
      .select("item_id, institution_name, status, last_error, last_synced_at, access_token")
      .order("institution_name");
    if (error) throw new Error(error.message);

    const problems: {
      name: string; reason: string; lastData: string | null; hours: number | null;
    }[] = [];

    for (const it of items ?? []) {
      const name = it.institution_name ?? it.item_id;

      // Skipped entirely by plaid-sync, so it would otherwise stay silent.
      if (it.status === "needs_reauth") {
        problems.push({ name, reason: "Needs reconnect", lastData: it.last_synced_at, hours: null });
        continue;
      }

      try {
        const r = await plaid("/item/get", { access_token: it.access_token });
        const st = r.status?.transactions ?? {};
        const lastOk: string | null = st.last_successful_update ?? null;
        const h = hoursSince(lastOk);
        const itemErr = r.item?.error?.error_code ?? null;

        if (itemErr) {
          problems.push({ name, reason: `Plaid error: ${itemErr}`, lastData: lastOk, hours: h });
        } else if (h == null) {
          problems.push({ name, reason: "Plaid has never delivered data", lastData: null, hours: null });
        } else if (h > STALE_HOURS) {
          problems.push({ name, reason: `No data from the bank in ${Math.floor(h)}h`, lastData: lastOk, hours: h });
        }
      } catch (e) {
        problems.push({
          name,
          reason: `Could not read item status: ${String((e as Error)?.message ?? e)}`,
          lastData: it.last_synced_at,
          hours: null,
        });
      }
    }

    if (problems.length === 0) {
      return new Response(JSON.stringify({ ok: true, checked: items?.length ?? 0, stale: 0 }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    const resendKey = Deno.env.get("RESEND_API_KEY");
    const recipients = (Deno.env.get("ALERT_EMAIL_RECIPIENTS") ?? "")
      .split(",").map((e) => e.trim()).filter(Boolean);
    if (!resendKey || recipients.length === 0) {
      return new Response(
        JSON.stringify({ error: "email config missing (RESEND_API_KEY / ALERT_EMAIL_RECIPIENTS)", problems }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }

    const rows = problems.map((p) => `
      <tr>
        <td style="padding:8px 12px;border-bottom:1px solid #eee;font-weight:600">${p.name}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #eee;color:#b91c1c">${p.reason}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #eee;color:#666">${
          p.lastData ? new Date(p.lastData).toLocaleString("en-US") : "—"
        }</td>
      </tr>`).join("");

    const html = `
      <div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:620px">
        <h2 style="margin:0 0 4px">Bank feed problem</h2>
        <p style="margin:0 0 16px;color:#666">
          ${problems.length} of ${items?.length ?? 0} connections ${problems.length === 1 ? "is" : "are"}
          not delivering transactions. A feed can stall while the app still shows a recent sync,
          so this is checked against Plaid directly.
        </p>
        <table style="border-collapse:collapse;width:100%;font-size:14px">
          <tr style="text-align:left;color:#666;font-size:12px;text-transform:uppercase">
            <th style="padding:8px 12px">Bank</th><th style="padding:8px 12px">Problem</th>
            <th style="padding:8px 12px">Plaid last got data</th>
          </tr>
          ${rows}
        </table>
        <p style="margin:20px 0 0;font-size:14px">
          Fix: open <a href="https://cards.vowideas.com">cards.vowideas.com</a> →
          <b>Manage banks</b> → the circular-arrows button to force a refresh, or
          <b>Reconnect</b> if that doesn't clear it.
        </p>
      </div>`;

    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: "CardTrack Alerts <cardtrack@honeyera.com>",
        to: recipients,
        subject: `${problems.length} bank feed${problems.length === 1 ? "" : "s"} not updating`,
        html,
      }),
    });
    if (!res.ok) throw new Error(`Resend: ${await res.text()}`);

    return new Response(JSON.stringify({ ok: true, checked: items?.length ?? 0, stale: problems.length }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: String((e as Error)?.message ?? e) }), {
      status: 500, headers: { "Content-Type": "application/json" },
    });
  }
});
