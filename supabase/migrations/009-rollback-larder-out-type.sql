-- Undo of 008: drops the 13-argument larder_log_meal. Then re-run the larder_log_meal and larder_undo_meal definitions from 006-larder-chat-helpers.sql (and its grants) to get the previous versions back.
-- Meals already marked with outType stay as normal data.
drop function if exists public.larder_log_meal(text, date, text, text, text, text, text, numeric, jsonb, jsonb, jsonb, text, text);
