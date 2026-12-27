-- GIGS v1.00 (27 Dec 2026): one-off DATA import, no schema change. Copies Pete's six upcoming ticketed events from PeteCal's `events` table
-- into pal_music as `mygig_mg_<id>` rows so the new Gigs app lists them as Tickets booked. The PeteCal rows are NOT changed or deleted.
-- Not copied: bank holidays, annual leave, lunches, the Edinburgh day and the Liverpool hotel stay (not gigs). Re-runnable: existing rows are left alone.
-- Undo: 029-rollback-gigs-import-petecal-bookings.sql.
insert into public.pal_music (user_id, record_key, data, updated_at)
select e.user_id, 'mygig_mg_' || e.id,
  jsonb_strip_nulls(jsonb_build_object(
    'id', 'mg_' || e.id,
    'name', btrim(replace(e.data->>'name', '⚠️', '')),
    'kind', case e.data->>'gigType' when 'comedy' then 'comedy' when 'music' then 'music' else 'other' end,
    'gigType', e.data->>'gigType',
    'date', e.data->>'date',
    'time', nullif(e.data->>'time', ''),
    'venue', case when e.data->>'venue' = 'Glasgow' then null else nullif(e.data->>'venue', '') end,
    'city', case when e.data->>'venue' = 'Glasgow' or e.data->>'venue' like '%Glasgow%' then 'Glasgow' else null end,
    'ticketPrice', case when coalesce(nullif(e.data->>'ticketPrice', '')::numeric, 0) > 0 then e.data->>'ticketPrice' else null end,
    'ticketUrl', case when e.data->>'ticketUrl' ~ '^https://' then e.data->>'ticketUrl' else null end,
    'ticketNote', nullif(coalesce(nullif(e.data->>'ticketNote', ''), case when e.data->>'ticketUrl' !~ '^https://' then nullif(e.data->>'ticketUrl', '') end, case when e.data->>'id' = 'gat_mx7ndkxorbpc2g' then e.data->>'notes' end), ''),
    'booked', true, 'src', 'petecal', 'importedFrom', e.id,
    'updatedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))),
  now()
from public.events e
where e.id in ('gat_mvxx3dy9mpasfz','gat_mwjccvzwnsthar','gat_mx7ndkxorbpc2g','mqltu6sigrdbtwb9fkh','mqltvnodhwwfmag8o5','gat_mxjbxaqf64bi2s')
on conflict (user_id, record_key) do nothing;
