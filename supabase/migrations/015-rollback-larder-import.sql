-- Rollback of 014-larder-import.sql. Import records (import_*, shopwords_*) and items already created stay as harmless data.
drop view if exists public.larder_import_v;
drop function if exists public.larder_undo_import(text);
drop function if exists public.larder_import_confirm(text, boolean);
drop function if exists public.larder_import_draft(text, text, date, text, jsonb, boolean, text);
drop function if exists public._imp_duplicate(uuid, text, text, text, jsonb);
drop function if exists public._imp_addguess(jsonb, text);
drop function if exists public._imp_fill(jsonb, jsonb, text[]);
drop function if exists public._imp_base(numeric, text);
drop function if exists public._imp_norm(text);
