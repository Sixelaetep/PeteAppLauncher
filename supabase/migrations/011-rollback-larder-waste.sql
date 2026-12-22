-- Undo of 010-larder-waste.sql: removes the function and view only. waste_* records already written are normal data and stay.
drop view if exists public.larder_waste_v;
drop function if exists public.larder_log_waste(text, date, jsonb, text, text);
drop function if exists public.larder_undo_waste(text);
