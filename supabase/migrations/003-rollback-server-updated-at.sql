-- Undo of 002: removes the trigger, the function and the indexes. Apps keep working (they stamp updated_at themselves).
do $m$
declare t text;
begin
  for t in select tb.table_name from information_schema.tables tb where tb.table_schema = 'public' and tb.table_type = 'BASE TABLE'
  loop
    execute format('drop trigger if exists pal_touch_updated_at on public.%I', t);
    execute format('drop index if exists public.%I', t || '_user_updated_idx');
  end loop;
end $m$;
drop function if exists public.pal_touch_updated_at();
