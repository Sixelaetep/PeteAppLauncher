-- ALERTS-1 (2 Jan 2027). Runs the pal-alerts Edge Function every minute (pg_cron + pg_net, both already installed).
-- Apply only after 046 and after the function is deployed. The key is read from pal_alerts_private at call time (never written here).
-- Undo: 049-rollback-alerts-schedule.sql.
do $$ begin perform cron.unschedule('pal-alerts-every-minute'); exception when others then null; end $$;
select cron.schedule('pal-alerts-every-minute', '* * * * *', $job$
  select net.http_post(
    url := 'https://gnzxsbbmfwmtkqidxgoj.supabase.co/functions/v1/pal-alerts',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-alerts-key', (select value from public.pal_alerts_private where key = 'cron_key')),
    body := '{"action":"run"}'::jsonb,
    timeout_milliseconds := 25000
  );
$job$);
