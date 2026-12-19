-- Undo for 004-larder-table.sql. WARNING: deletes every Larder record (stock, recipes, plans). Take a Larder backup first.
drop table if exists public.pal_larder;
