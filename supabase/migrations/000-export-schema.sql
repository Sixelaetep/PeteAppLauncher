-- READ-ONLY. Run in Supabase SQL editor and paste the single result cell (JSON) back to Claude.
-- Lists tables, columns, row counts, RLS policies, triggers, indexes and functions in schema public.
select jsonb_pretty(jsonb_build_object(
  'tables', (select jsonb_agg(jsonb_build_object('table', c.relname, 'rls', c.relrowsecurity, 'approx_rows', c.reltuples::bigint,
      'columns', (select jsonb_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || case when a.attnotnull then ' not null' else '' end order by a.attnum)
                  from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped)))
             from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'),
  'policies', (select jsonb_agg(jsonb_build_object('table', tablename, 'name', policyname, 'cmd', cmd, 'roles', roles, 'using', qual, 'check', with_check))
               from pg_policies where schemaname = 'public'),
  'triggers', (select jsonb_agg(jsonb_build_object('table', event_object_table, 'name', trigger_name, 'event', event_manipulation, 'action', action_statement))
               from information_schema.triggers where trigger_schema = 'public'),
  'indexes', (select jsonb_agg(jsonb_build_object('table', tablename, 'def', indexdef)) from pg_indexes where schemaname = 'public'),
  'functions', (select jsonb_agg(p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public')
)) as schema_export;
