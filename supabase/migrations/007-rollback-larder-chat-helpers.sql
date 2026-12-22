-- Undo of 006-larder-chat-helpers.sql: removes the views and functions only. Records already written by larder_log_meal (tx_log_*, Gym rows) are normal data and stay.
drop function if exists public.larder_log_meal(text, date, text, text, text, text, text, numeric, jsonb, jsonb, jsonb);
drop function if exists public.larder_undo_meal(text);
drop view if exists public.larder_stock_v, public.larder_recipes_v, public.larder_saved_v;
drop function if exists public.larder_owner();
drop function if exists public._lm_num(text);
drop function if exists public._lm_slug(text);
