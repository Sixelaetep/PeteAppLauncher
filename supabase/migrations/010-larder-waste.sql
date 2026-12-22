-- LARDER-004 (22 Dec 2026). Waste logging for chat: larder_log_waste, larder_undo_waste, view larder_waste_v. Pete approved 22 Dec 13:44 after Food & Recipes' data check.
-- Additive only: no table, column or policy changes. One new record family in pal_larder: waste_<ref> (one per call). Safe to re-run. Undo: 011-rollback-larder-waste.sql.
-- Rules as larder_log_meal: one transaction, owner looked up in the database (never a parameter, never in the repo), no anon access, repeat of a ref returns the first result with repeat:true,
-- undo adds back the amount taken (never restores an old total) and the ref can be used again. Spec: project files larder/waste-record-shape.md.

create or replace function public.larder_log_waste(
  p_ref text, p_date date, p_items jsonb, p_reason text default 'other', p_note text default null
) returns jsonb language plpgsql as $f$
declare
  v_owner uuid := public.larder_owner();
  v_now text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_key text := 'waste_' || p_ref;
  v_old jsonb; it jsonb; agg jsonb := '[]'; a jsonb; idx int; k text; q numeric; r jsonb; cur numeric; taken numeric; aft numeric;
  v_ltype text; v_del boolean; v_reason text; v_unit text; v_whole boolean; v_lines jsonb := '[]'; v_undo jsonb := '[]'; v_short jsonb := '[]'; v_none jsonb := '[]'; v_thrown jsonb := '[]';
  v_ub text; v_src text; v_sum jsonb; v_est boolean;
begin
  if v_owner is null then raise exception 'larder owner not found'; end if;
  if p_ref is null or p_ref !~ '^[A-Za-z0-9._-]{3,60}$' then raise exception 'p_ref must be 3-60 letters, digits, . _ -'; end if;
  if p_reason not in ('out_of_date','went_off','leftovers_not_eaten','cooked_too_much','other') then raise exception 'unknown reason %', p_reason; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'p_items must be a non-empty array'; end if;
  perform pg_advisory_xact_lock(hashtext(v_key));
  select data into v_old from public.pal_larder where user_id = v_owner and record_key = v_key;
  if v_old is not null and v_old->>'status' = 'done' then return (v_old->'summary') || '{"repeat": true}'::jsonb; end if;

  -- combine the same key given twice: quantities add up; a line with no qty means "all that is left" and wins
  for it in select * from jsonb_array_elements(p_items) loop
    k := it->>'key';
    if k is not null then
      idx := null;
      for i in 0 .. jsonb_array_length(agg) - 1 loop if agg->i->>'key' = k then idx := i; end if; end loop;
      if idx is not null then
        a := agg->idx;
        if public._lm_num(it->>'qty') is null or public._lm_num(a->>'qty') is null then a := a - 'qty';
        else a := a || jsonb_build_object('qty', public._lm_num(a->>'qty') + public._lm_num(it->>'qty')); end if;
        if coalesce((it->>'estimate')::boolean, false) then a := a || '{"estimate": true}'::jsonb; end if;
        agg := jsonb_set(agg, array[idx::text], a);
        continue;
      end if;
    end if;
    agg := agg || jsonb_build_array(it);
  end loop;

  for it in select * from jsonb_array_elements(agg) loop
    r := null; v_unit := null;
    k := it->>'key'; q := public._lm_num(it->>'qty'); v_reason := coalesce(it->>'reason', p_reason); v_est := coalesce((it->>'estimate')::boolean, false);
    if v_reason not in ('out_of_date','went_off','leftovers_not_eaten','cooked_too_much','other') then raise exception 'unknown reason %', v_reason; end if;
    if it ? 'qty' and (q is null or q <= 0) then raise exception 'qty must be a number above 0 (or leave it out for all that is left)'; end if;
    if k is not null then
      if k not like 'item\_%' then raise exception 'item keys start with item_'; end if;
      select data into r from public.pal_larder where user_id = v_owner and record_key = k for update;
      if r is null or coalesce((r->>'_deleted')::boolean, false) then raise exception 'unknown or deleted item %', k; end if;
      v_unit := coalesce(r->>'unit', '');
      if it->>'unit' is not null and lower(trim(it->>'unit')) <> lower(trim(v_unit)) then raise exception 'unit % does not match the item''s unit % (%)', it->>'unit', v_unit, k; end if;
      cur := coalesce(public._lm_num(r->>'qty'), 0);
      if q is null then
        if cur <= 0 then v_none := v_none || jsonb_build_object('key', k, 'name', r->>'name'); continue; end if;
        q := cur; v_whole := true;
      else v_whole := q >= cur; end if;
      taken := least(q, cur); aft := round(cur - taken, 3);
      if q > cur then v_short := v_short || jsonb_build_object('key', k, 'name', r->>'name', 'short', round(q - cur, 3), 'unit', v_unit); end if;
      select l->>'type' into v_ltype from public.pal_larder s, jsonb_array_elements(s.data->'locations') l
        where s.user_id = v_owner and s.record_key = 'settings' and l->>'id' = r->>'loc' limit 1;
      v_ltype := coalesce(v_ltype, case when r->>'loc' ~ '^box' then 'box' else 'cupboard' end);
      v_del := aft <= 0 and taken > 0 and coalesce(public._lm_num(r->>'keepMin'), 0) = 0 and v_ltype not in ('box', 'cupboard');
      if taken > 0 then
        update public.pal_larder set data = r || jsonb_build_object('qty', aft, 'updated_at', v_now, 'by', 'claude') || case when v_del then '{"_deleted": true}'::jsonb else '{}'::jsonb end
          where user_id = v_owner and record_key = k;
      end if;
      v_ub := coalesce(nullif(r->>'throwBy', ''), nullif(r->>'useBy', ''), nullif(r->>'bestBefore', ''));
      v_src := case when nullif(r->>'throwBy', '') is not null then 'throwBy' when nullif(r->>'useBy', '') is not null then 'useBy' when nullif(r->>'bestBefore', '') is not null then 'bestBefore' end;
      v_lines := v_lines || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('itemKey', k, 'name', r->>'name', 'brand', nullif(r->>'brand', ''), 'qty', q, 'unit', v_unit, 'taken', taken,
        'estimate', v_est, 'whole', v_whole, 'reason', v_reason, 'useBy', v_ub, 'useBySource', v_src, 'wasLeftover', coalesce(r->>'kind', '') = 'leftover', 'recipeKey', nullif(r->>'recipeId', ''))));
      v_undo := v_undo || jsonb_build_array(jsonb_build_object('itemId', k, 'taken', taken, 'removed', v_del));
    else
      if nullif(trim(coalesce(it->>'name', '')), '') is null or q is null or nullif(trim(coalesce(it->>'unit', '')), '') is null then raise exception 'an item with no key needs name, qty and unit'; end if;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('itemKey', null, 'name', it->>'name', 'qty', q, 'unit', it->>'unit', 'taken', 0, 'estimate', v_est, 'whole', false, 'reason', v_reason, 'wasLeftover', false, 'notInStock', true));
    end if;
    v_thrown := v_thrown || jsonb_build_object('name', coalesce(r->>'name', it->>'name'), 'qty', q, 'unit', coalesce(v_unit, it->>'unit'), 'reason', v_reason);
  end loop;

  v_sum := jsonb_strip_nulls(jsonb_build_object('ref', p_ref, 'repeat', false, 'date', p_date::text, 'recorded', jsonb_array_length(v_lines), 'thrown', v_thrown,
    'short', case when jsonb_array_length(v_short) > 0 then v_short end, 'nothingLeft', case when jsonb_array_length(v_none) > 0 then v_none end));
  if jsonb_array_length(v_lines) = 0 then return v_sum; end if;   -- nothing to record (everything was already at 0): save nothing
  insert into public.pal_larder (user_id, record_key, data) values (v_owner, v_key, jsonb_strip_nulls(jsonb_build_object('id', v_key, 'type', 'waste', 'v', 1, 'status', 'done', 'at', v_now,
    'by', 'claude', 'date', p_date::text, 'reason', p_reason, 'note', p_note, 'lines', v_lines, 'undo', jsonb_build_object('allocs', v_undo), 'summary', v_sum, 'updated_at', v_now)))
    on conflict (user_id, record_key) do update set data = excluded.data;
  return v_sum;
end $f$;

create or replace function public.larder_undo_waste(p_ref text) returns jsonb language plpgsql as $f$
declare
  v_owner uuid := public.larder_owner();
  v_now text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_key text := 'waste_' || p_ref; v_tx jsonb; a jsonb; r jsonb;
begin
  perform pg_advisory_xact_lock(hashtext(v_key));
  select data into v_tx from public.pal_larder where user_id = v_owner and record_key = v_key for update;
  if v_tx is null or v_tx->>'status' <> 'done' then return jsonb_build_object('ref', p_ref, 'undone', false, 'reason', 'nothing to undo'); end if;
  for a in select * from jsonb_array_elements(v_tx->'undo'->'allocs') loop
    if coalesce((a->>'taken')::numeric, 0) > 0 then
      select data into r from public.pal_larder where user_id = v_owner and record_key = a->>'itemId' for update;
      if r is not null then
        update public.pal_larder set data = (r - '_deleted') || jsonb_build_object('qty', round(coalesce(public._lm_num(r->>'qty'), 0) + (a->>'taken')::numeric, 3), 'updated_at', v_now, 'by', 'claude')
          where user_id = v_owner and record_key = a->>'itemId';
      end if;
    end if;
  end loop;
  update public.pal_larder set data = v_tx || jsonb_build_object('status', 'undone', 'updated_at', v_now) where user_id = v_owner and record_key = v_key;
  return jsonb_build_object('ref', p_ref, 'undone', true);
end $f$;

create or replace view public.larder_waste_v with (security_invoker = true) as
select w.record_key as ref_key, w.data->>'date' as date, coalesce(l->>'reason', w.data->>'reason') as reason, l->>'name' as name, l->>'brand' as brand,
       public._lm_num(l->>'qty') as qty, l->>'unit' as unit, coalesce((l->>'estimate')::boolean, false) as estimate, coalesce((l->>'whole')::boolean, false) as whole,
       l->>'itemKey' as item_key, public._lm_num(l->>'taken') as taken, coalesce((l->>'wasLeftover')::boolean, false) as was_leftover, l->>'useBy' as use_by, w.data->>'note' as note
from public.pal_larder w, jsonb_array_elements(w.data->'lines') l
where w.record_key like 'waste\_%' and w.data->>'status' = 'done' and coalesce((w.data->>'_deleted')::boolean, false) = false;

revoke all on function public.larder_log_waste(text, date, jsonb, text, text) from public, anon;
revoke all on function public.larder_undo_waste(text) from public, anon;
grant execute on function public.larder_log_waste(text, date, jsonb, text, text) to authenticated;
grant execute on function public.larder_undo_waste(text) to authenticated;
revoke all on public.larder_waste_v from public, anon;
grant select on public.larder_waste_v to authenticated;
