-- Undo for 048-alerts-schedule.sql: stops the every-minute alert run (no alert is sent after this).
select cron.unschedule('pal-alerts-every-minute');
