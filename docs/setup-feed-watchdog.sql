-- =====================================================================
-- Daily stale-bank-feed alert — schedule. Run in the PERSONAL project
-- (cihandjyoojthqjfqarf) SQL editor.
--
-- NOT the same as docs/setup-sync-watchdog.sql: that one points at the WORK
-- project and only checks our own last_synced_at. This checks PLAID's
-- last_successful_update, which is the figure that actually detects an outage.
--
-- Prereq (do this first):
--   npx supabase functions deploy feed-watchdog --project-ref cihandjyoojthqjfqarf
-- Secrets are already set from attention-alert:
--   CRON_SECRET, RESEND_API_KEY, ALERT_EMAIL_RECIPIENTS
--
-- Replace <CRON_SECRET> below with the real value before running.
-- =====================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Idempotent: drop any previous copy before (re)scheduling.
select cron.unschedule('feed-watchdog-daily')
where exists (select 1 from cron.job where jobname = 'feed-watchdog-daily');

-- 13:00 UTC = 8am ET. Early enough to act on it the same day.
select cron.schedule(
  'feed-watchdog-daily',
  '0 13 * * *',
  $$
  select net.http_post(
    url := 'https://cihandjyoojthqjfqarf.supabase.co/functions/v1/feed-watchdog',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', '<CRON_SECRET>'
    ),
    body := '{}'::jsonb
  );
  $$
);

-- ---- Check -----------------------------------------------------------
-- select jobname, schedule, active from cron.job;
--
-- Test it immediately (emails only if something is actually stale):
--   select net.http_post(
--     url := 'https://cihandjyoojthqjfqarf.supabase.co/functions/v1/feed-watchdog',
--     headers := jsonb_build_object('Content-Type','application/json','x-cron-secret','<CRON_SECRET>'),
--     body := '{}'::jsonb);
--
-- Recent runs:
--   select * from cron.job_run_details order by start_time desc limit 10;
