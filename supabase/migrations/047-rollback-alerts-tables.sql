-- Undo for 046-alerts-tables.sql. WARNING: deletes alert settings and device subscriptions (alerts would have to be turned on again).
-- Run 049-rollback-alerts-schedule.sql first if the schedule was added.
drop table if exists public.pal_alerts;
drop table if exists public.pal_alerts_private;
