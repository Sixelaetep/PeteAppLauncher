-- PERF-002 (19 Dec 2026). Needed by the "pull only changed rows" sync (not built yet; the apps work exactly as before without it).
-- 1) A trigger sets updated_at = now() (server clock) on every insert/update, so a phone with a wrong clock cannot hide changes.
-- 2) An index on (user_id, updated_at) keeps the filtered pull quick as tables grow.
-- Safe to re-run. Existing rows are not changed. Undo: 003-rollback-server-updated-at.sql.
create or replace function public.pal_touch_updated_at() returns trigger language plpgsql as $f$
begin new.updated_at := now(); return new; end $f$;

do $m$
declare t text;
begin
  for t in
    select tb.table_name from information_schema.tables tb
    where tb.table_schema = 'public' and tb.table_type = 'BASE TABLE'
      and (select count(*) from information_schema.columns x where x.table_schema = 'public' and x.table_name = tb.table_name
           and x.column_name in ('user_id', 'record_key', 'data', 'updated_at')) = 4
  loop
    execute format('drop trigger if exists pal_touch_updated_at on public.%I', t);
    execute format('create trigger pal_touch_updated_at before insert or update on public.%I for each row execute function public.pal_touch_updated_at()', t);
    execute format('create index if not exists %I on public.%I (user_id, updated_at)', t || '_user_updated_idx', t);
    raise notice 'done: %', t;
  end loop;
end $m$;
