-- READ-ONLY. Shows which tables migration 002 will touch (base tables in public with user_id, record_key, data and updated_at).
select t.table_name, c.data_type as updated_at_type
from information_schema.tables t
join information_schema.columns c on c.table_schema = t.table_schema and c.table_name = t.table_name and c.column_name = 'updated_at'
where t.table_schema = 'public' and t.table_type = 'BASE TABLE'
  and (select count(*) from information_schema.columns x where x.table_schema = 'public' and x.table_name = t.table_name
       and x.column_name in ('user_id', 'record_key', 'data', 'updated_at')) = 4
order by 1;
