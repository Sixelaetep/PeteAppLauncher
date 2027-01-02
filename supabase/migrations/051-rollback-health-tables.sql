-- Undo 050-health-tables.sql (removes the private health tables and all data in them).
drop table if exists public.health_raw;
drop table if exists public.health_daily;
