-- LARDER-003 (22 Dec 2026). larder_log_meal gets optional p_out_type (restaurant | takeaway | other) and p_where for meals out. Pete approved 22 Dec 13:14 after Food & Recipes' data check.
-- Replaces the 006 version (old signature dropped so only one exists). Existing calls keep working: both new inputs are optional and last. Same access rules as 006.
-- With status 'out' on a planned meal it sets outType and where, keeps the meal's gtId and note (a note is only added if there is none). With status 'skipped' plus p_out_type the meal eaten instead is added as an 'out' meal.
-- With no p_week_meal and p_out_type given, an 'out' meal not in the plan is added to that week. Undo restores the original meal exactly (or removes the added one). Older records are not changed.
-- Rollback: 009-rollback-larder-out-type.sql.
drop function if exists public.larder_log_meal(text, date, text, text, text, text, text, numeric, jsonb, jsonb, jsonb);
create or replace function public.larder_log_meal(
  p_ref text, p_date date, p_slot text, p_text text default null, p_week_meal text default null, p_status text default 'cooked',
  p_recipe_key text default null, p_portions numeric default null, p_items jsonb default '[]'::jsonb, p_gym jsonb default null, p_leftover jsonb default null,
  p_out_type text default null, p_where text default null
) returns jsonb language plpgsql as $f$
declare
  v_owner uuid := public.larder_owner();
  v_now text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_txk text := 'tx_log_' || p_ref;
  v_old jsonb; it jsonb; k text; q numeric; r jsonb; cur numeric; taken numeric; aft numeric; v_ltype text; v_del boolean;
  v_lines jsonb := '[]'; v_ded jsonb := '[]'; v_short jsonb := '[]';
  v_week jsonb; v_wk text; v_meals jsonb; v_prev text; v_found boolean; v_added text;
  g jsonb; v_kind text; v_gym jsonb; v_skey text; v_name text; v_kcal numeric; v_pro numeric; v_cnt numeric; v_ml numeric; v_meal text; v_gk text; v_ent jsonb; v_fold jsonb;
  v_lok text; v_sum jsonb; v_prevmeal jsonb;
begin
  if v_owner is null then raise exception 'larder owner not found'; end if;
  if p_ref is null or p_ref !~ '^[A-Za-z0-9._-]{3,60}$' then raise exception 'p_ref must be 3-60 letters, digits, . _ -'; end if;
  if p_status not in ('cooked','skipped','out') then raise exception 'p_status must be cooked, skipped or out'; end if;
  if p_out_type is not null and p_out_type not in ('restaurant','takeaway','other') then raise exception 'p_out_type must be restaurant, takeaway or other'; end if;
  if p_out_type is not null and p_status not in ('out','skipped') then raise exception 'p_out_type only goes with status out or skipped'; end if;
  perform pg_advisory_xact_lock(hashtext(v_txk));
  select data into v_old from public.pal_larder where user_id = v_owner and record_key = v_txk;
  if v_old is not null and v_old->>'status' = 'done' then return (v_old->'summary') || '{"repeat": true}'::jsonb; end if;

  -- stock
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    k := it->>'key'; q := public._lm_num(it->>'qty');
    if k is null or k not like 'item\_%' or q is null or q <= 0 then raise exception 'each item needs a key item_... and qty > 0'; end if;
    select data into r from public.pal_larder where user_id = v_owner and record_key = k for update;
    if r is null or coalesce((r->>'_deleted')::boolean, false) then raise exception 'unknown or deleted item %', k; end if;
    cur := coalesce(public._lm_num(r->>'qty'), 0);
    taken := least(q, cur); aft := round(cur - taken, 3);
    if q > cur then v_short := v_short || jsonb_build_object('key', k, 'name', r->>'name', 'short', round(q - cur, 3), 'unit', r->>'unit'); end if;
    select l->>'type' into v_ltype from public.pal_larder s, jsonb_array_elements(s.data->'locations') l
      where s.user_id = v_owner and s.record_key = 'settings' and l->>'id' = r->>'loc' limit 1;
    v_ltype := coalesce(v_ltype, case when r->>'loc' ~ '^box' then 'box' else 'cupboard' end);
    -- the app's own rule: a used-up fresh item leaves the list; staples (keepMin), cupboard items and emergency boxes stay at 0
    v_del := aft <= 0 and coalesce(public._lm_num(r->>'keepMin'), 0) = 0 and v_ltype not in ('box', 'cupboard');
    update public.pal_larder set data = r || jsonb_build_object('qty', aft, 'usesSinceCheck', coalesce(public._lm_num(r->>'usesSinceCheck'), 0) + 1, 'updated_at', v_now, 'by', 'claude')
        || case when v_del then '{"_deleted": true}'::jsonb else '{}'::jsonb end
      where user_id = v_owner and record_key = k;
    v_lines := v_lines || jsonb_build_object('name', r->>'name', 'qty', q, 'unit', coalesce(r->>'unit',''), 'short', greatest(q - cur, 0), 'allocs',
      jsonb_build_array(jsonb_build_object('itemId', k, 'name', r->>'name', 'brand', coalesce(r->>'brand',''), 'loc', coalesce(r->>'loc',''), 'before', cur, 'after', aft,
        'taken', taken, 'qty', taken, 'unit', coalesce(r->>'unit',''), 'assumed', false, 'removed', v_del)));
    v_ded := v_ded || jsonb_build_object('key', k, 'name', r->>'name', 'taken', taken, 'left', aft, 'unit', r->>'unit');
  end loop;

  -- week plan
  if p_week_meal is not null then
    v_wk := 'week_' || to_char(date_trunc('week', left(p_week_meal, 10)::date)::date, 'YYYY-MM-DD');
    select data into v_week from public.pal_larder where user_id = v_owner and record_key = v_wk for update;
    if v_week is null then raise exception 'week record % not found', v_wk; end if;
    select e->>'status', true, e into v_prev, v_found, v_prevmeal from jsonb_array_elements(v_week->'meals') e where e->>'id' = p_week_meal;
    if not coalesce(v_found, false) then raise exception 'meal % not in %', p_week_meal, v_wk; end if;
    select jsonb_agg(case when e->>'id' = p_week_meal then e || jsonb_build_object('status', p_status) || case when p_status = 'out' and p_text is not null and coalesce(e->>'note','') = '' then jsonb_build_object('note', p_text) else '{}'::jsonb end || jsonb_strip_nulls(jsonb_build_object('outType', case when p_status = 'out' then p_out_type end, 'where', case when p_status = 'out' then p_where end)) else e end order by o)
      into v_meals from jsonb_array_elements(v_week->'meals') with ordinality t(e, o);
    if p_status = 'skipped' then
      v_added := p_date::text || '-' || p_slot || '-eaten-' || public._lm_slug(p_ref);
      v_meals := v_meals || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('id', v_added, 'day', p_date::text, 'meal', p_slot, 'text', coalesce(p_text, 'Eaten instead'),
        'status', case when p_out_type is not null then 'out' else 'cooked' end, 'portions', p_portions, 'recipeId', p_recipe_key, 'outType', p_out_type, 'where', p_where)));
    end if;
    update public.pal_larder set data = v_week || jsonb_build_object('meals', v_meals, 'updated_at', v_now, 'by', 'claude') where user_id = v_owner and record_key = v_wk;
  elsif p_out_type is not null then
    -- a meal out that was never in the plan: add it to the week of p_date as an 'out' meal
    v_wk := 'week_' || to_char(date_trunc('week', p_date)::date, 'YYYY-MM-DD');
    select data into v_week from public.pal_larder where user_id = v_owner and record_key = v_wk for update;
    if v_week is null then raise exception 'week record % not found', v_wk; end if;
    v_added := p_date::text || '-' || p_slot || '-out-' || public._lm_slug(p_ref);
    update public.pal_larder set data = v_week || jsonb_build_object('meals', coalesce(v_week->'meals', '[]'::jsonb) || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('id', v_added, 'day', p_date::text,
      'meal', p_slot, 'text', coalesce(p_text, 'Eating out'), 'status', 'out', 'portions', p_portions, 'outType', p_out_type, 'where', p_where))), 'updated_at', v_now, 'by', 'claude')
      where user_id = v_owner and record_key = v_wk;
  end if;

  -- Gym (optional): one nutrition entry OR one water entry, never both
  g := p_gym;
  if g is not null then
    v_kind := coalesce(g->>'kind', 'food');
    v_kcal := coalesce(public._lm_num(g->>'kcal'), 0); v_pro := coalesce(public._lm_num(g->>'protein'), 0); v_cnt := coalesce(public._lm_num(g->>'count'), 1);
    v_name := coalesce(g->>'name', p_text); v_skey := g->>'savedKey';
    if v_cnt <= 0 or v_name is null then raise exception 'gym needs a name (or p_text) and count > 0'; end if;
    if v_kind = 'food' then
      v_meal := coalesce(g->>'meal', case when p_slot in ('breakfast','lunch','dinner','snack') then p_slot else 'snack' end);
      if v_skey is not null then
        select data->>'name' into v_name from public.gym_saved_meals where user_id = v_owner and record_key = v_skey and coalesce((data->>'_deleted')::boolean, false) = false;
        if v_name is null then raise exception 'saved meal % not found', v_skey; end if;
      elsif coalesce((g->>'createSaved')::boolean, false) then
        v_skey := 'svmeal_claude_' || public._lm_slug(v_name);
        insert into public.gym_saved_meals (user_id, record_key, data) values (v_owner, v_skey, jsonb_build_object('id', v_skey, 'meal', v_meal, 'name', v_name,
          'calories', v_kcal, 'protein', v_pro, 'quickAdd', false, 'volumeMl', 0, 'createdAt', v_now, 'updatedAt', v_now))
          on conflict (user_id, record_key) do update set data = excluded.data where coalesce((gym_saved_meals.data->>'_deleted')::boolean, false);
      end if;
      v_fold := null;
      if v_skey is not null then
        select e.record_key into v_gk from public.gym_nutrition_entries e where e.user_id = v_owner and coalesce((e.data->>'_deleted')::boolean, false) = false
          and e.data->>'date' = p_date::text and e.data->>'savedItemId' = v_skey and coalesce(e.data->>'meal', '') = v_meal
          and public._lm_num(e.data->>'perUnitCal') = v_kcal and public._lm_num(e.data->>'perUnitProtein') = v_pro order by e.data->>'updatedAt' desc limit 1;
      else v_gk := null; end if;
      if v_gk is not null then
        update public.gym_nutrition_entries e set data = e.data || jsonb_build_object('count', coalesce(public._lm_num(e.data->>'count'), 1) + v_cnt,
            'calories', (coalesce(public._lm_num(e.data->>'count'), 1) + v_cnt) * v_kcal, 'protein', (coalesce(public._lm_num(e.data->>'count'), 1) + v_cnt) * v_pro, 'updatedAt', v_now), updated_at = now()
          where e.user_id = v_owner and e.record_key = v_gk;
        v_gym := jsonb_build_object('table', 'nutrition', 'key', v_gk, 'folded', true, 'added', v_cnt);
      else
        v_gk := 'meal_claude_' || public._lm_slug(p_ref);
        v_ent := jsonb_strip_nulls(jsonb_build_object('id', v_gk, 'date', p_date::text, 'meal', v_meal, 'note', coalesce(g->>'note', 'Logged from chat'), 'count', v_cnt, 'source', 'larder',
          'protein', v_pro * v_cnt, 'calories', v_kcal * v_cnt, 'mealName', v_name, 'volumeMl', 0, 'perUnitMl', 0, 'perUnitCal', v_kcal, 'perUnitProtein', v_pro,
          'createdAt', v_now, 'updatedAt', v_now, 'savedItemId', v_skey));
        insert into public.gym_nutrition_entries (user_id, record_key, data, updated_at) values (v_owner, v_gk, v_ent, now())
          on conflict (user_id, record_key) do update set data = excluded.data, updated_at = now();
        v_gym := jsonb_build_object('table', 'nutrition', 'key', v_gk, 'folded', false, 'added', v_cnt);
      end if;
    elsif v_kind = 'drink' then
      v_ml := coalesce(public._lm_num(g->>'volumeMl'), 0);
      if v_skey is not null then
        select data->>'name' into v_name from public.gym_saved_water_items where user_id = v_owner and record_key = v_skey and coalesce((data->>'_deleted')::boolean, false) = false;
        if v_name is null then raise exception 'saved drink % not found', v_skey; end if;
      elsif coalesce((g->>'createSaved')::boolean, false) then
        v_skey := 'svwater_claude_' || public._lm_slug(v_name);
        insert into public.gym_saved_water_items (user_id, record_key, data) values (v_owner, v_skey, jsonb_build_object('id', v_skey, 'name', v_name, 'volumeMl', v_ml,
          'calories', v_kcal, 'protein', v_pro, 'quickAdd', false, 'createdAt', v_now, 'updatedAt', v_now))
          on conflict (user_id, record_key) do update set data = excluded.data where coalesce((gym_saved_water_items.data->>'_deleted')::boolean, false);
      else raise exception 'a drink needs savedKey or createSaved (the Gym water card groups by saved drink)'; end if;
      select e.record_key into v_gk from public.gym_water_entries e where e.user_id = v_owner and coalesce((e.data->>'_deleted')::boolean, false) = false
        and e.data->>'date' = p_date::text and e.data->>'savedItemId' = v_skey and public._lm_num(e.data->>'perUnitMl') = v_ml
        and public._lm_num(e.data->>'perUnitCal') = v_kcal and public._lm_num(e.data->>'perUnitProtein') = v_pro order by e.data->>'updatedAt' desc limit 1;
      if v_gk is not null then
        update public.gym_water_entries e set data = e.data || jsonb_build_object('count', coalesce(public._lm_num(e.data->>'count'), 1) + v_cnt,
            'volumeMl', (coalesce(public._lm_num(e.data->>'count'), 1) + v_cnt) * v_ml, 'calories', (coalesce(public._lm_num(e.data->>'count'), 1) + v_cnt) * v_kcal,
            'protein', (coalesce(public._lm_num(e.data->>'count'), 1) + v_cnt) * v_pro, 'updatedAt', v_now), updated_at = now()
          where e.user_id = v_owner and e.record_key = v_gk;
        v_gym := jsonb_build_object('table', 'water', 'key', v_gk, 'folded', true, 'added', v_cnt);
      else
        v_gk := 'water_claude_' || public._lm_slug(p_ref);
        v_ent := jsonb_build_object('id', v_gk, 'date', p_date::text, 'name', v_name, 'count', v_cnt, 'protein', v_pro * v_cnt, 'calories', v_kcal * v_cnt, 'volumeMl', v_ml * v_cnt,
          'perUnitMl', v_ml, 'perUnitCal', v_kcal, 'perUnitProtein', v_pro, 'savedItemId', v_skey, 'createdAt', v_now, 'updatedAt', v_now);
        insert into public.gym_water_entries (user_id, record_key, data, updated_at) values (v_owner, v_gk, v_ent, now())
          on conflict (user_id, record_key) do update set data = excluded.data, updated_at = now();
        v_gym := jsonb_build_object('table', 'water', 'key', v_gk, 'folded', false, 'added', v_cnt);
      end if;
    else raise exception 'gym kind must be food or drink'; end if;
  end if;

  -- leftover item (optional)
  if p_leftover is not null then
    v_lok := 'item_claude_lo_' || public._lm_slug(p_ref);
    insert into public.pal_larder (user_id, record_key, data) values (v_owner, v_lok, jsonb_strip_nulls(jsonb_build_object('id', v_lok, 'name', p_leftover->>'name',
      'kind', 'leftover', 'loc', coalesce(p_leftover->>'loc', 'fridge'), 'qty', coalesce(public._lm_num(p_leftover->>'portions'), 1), 'unit', 'portion',
      'useBy', p_leftover->>'useBy', 'madeOn', p_date::text, 'recipeId', p_leftover->>'recipeKey', 'updated_at', v_now, 'by', 'claude')))
      on conflict (user_id, record_key) do update set data = excluded.data;
  end if;

  v_sum := jsonb_strip_nulls(jsonb_build_object('ref', p_ref, 'repeat', false, 'deducted', v_ded, 'short', case when jsonb_array_length(v_short) > 0 then v_short end,
    'week', case when v_wk is not null then jsonb_build_object('record', v_wk, 'meal', p_week_meal, 'status', p_status, 'added', v_added, 'outType', p_out_type) end,
    'gym', v_gym, 'leftover', v_lok));
  insert into public.pal_larder (user_id, record_key, data) values (v_owner, v_txk, jsonb_strip_nulls(jsonb_build_object('id', v_txk, 'type', 'log', 'at', v_now, 'ref', p_ref,
    'lines', v_lines, 'status', 'done', 'applied', '{}'::jsonb, 'v', 1, 'by', 'claude', 'updated_at', v_now, 'summary', v_sum,
    'undo', jsonb_build_object('week', case when v_wk is not null then jsonb_build_object('record', v_wk, 'meal', p_week_meal, 'prev', v_prev, 'prevMeal', v_prevmeal, 'added', v_added) end, 'gym', v_gym, 'leftover', v_lok))))
    on conflict (user_id, record_key) do update set data = excluded.data;
  return v_sum;
end $f$;

-- ── undo: puts back what larder_log_meal changed; saved meals/drinks stay; safe to repeat; the ref can be used again afterwards ──
create or replace function public.larder_undo_meal(p_ref text) returns jsonb language plpgsql as $f$
declare
  v_owner uuid := public.larder_owner();
  v_now text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_txk text := 'tx_log_' || p_ref; v_tx jsonb; ln jsonb; a jsonb; r jsonb; u jsonb; v_week jsonb; v_meals jsonb; e jsonb; c numeric; tbl text;
begin
  perform pg_advisory_xact_lock(hashtext(v_txk));
  select data into v_tx from public.pal_larder where user_id = v_owner and record_key = v_txk for update;
  if v_tx is null or v_tx->>'status' <> 'done' then return jsonb_build_object('ref', p_ref, 'undone', false, 'reason', 'nothing to undo'); end if;
  for ln in select * from jsonb_array_elements(v_tx->'lines') loop
    for a in select * from jsonb_array_elements(ln->'allocs') loop
      if coalesce((a->>'taken')::numeric, 0) > 0 then
        select data into r from public.pal_larder where user_id = v_owner and record_key = a->>'itemId' for update;
        if r is not null then
          update public.pal_larder set data = (r - '_deleted') || jsonb_build_object('qty', round(coalesce(public._lm_num(r->>'qty'), 0) + (a->>'taken')::numeric, 3), 'updated_at', v_now, 'by', 'claude')
            where user_id = v_owner and record_key = a->>'itemId';
        end if;
      end if;
    end loop;
  end loop;
  u := v_tx->'undo';
  if u->'week' is not null then
    select data into v_week from public.pal_larder where user_id = v_owner and record_key = u->'week'->>'record' for update;
    if v_week is not null then
      select jsonb_agg(case when m->>'id' = u->'week'->>'meal' then coalesce(u->'week'->'prevMeal', m || jsonb_build_object('status', coalesce(u->'week'->>'prev', 'planned'))) else m end order by o)
        into v_meals from jsonb_array_elements(v_week->'meals') with ordinality t(m, o) where m->>'id' is distinct from u->'week'->>'added';
      update public.pal_larder set data = v_week || jsonb_build_object('meals', coalesce(v_meals, '[]'::jsonb), 'updated_at', v_now, 'by', 'claude')
        where user_id = v_owner and record_key = u->'week'->>'record';
    end if;
  end if;
  if u->'gym' is not null then
    tbl := case when u->'gym'->>'table' = 'water' then 'gym_water_entries' else 'gym_nutrition_entries' end;
    if tbl = 'gym_water_entries' then select data into e from public.gym_water_entries where user_id = v_owner and record_key = u->'gym'->>'key' for update;
    else select data into e from public.gym_nutrition_entries where user_id = v_owner and record_key = u->'gym'->>'key' for update; end if;
    if e is not null then
      c := coalesce(public._lm_num(e->>'count'), 1) - coalesce((u->'gym'->>'added')::numeric, 1);
      if (u->'gym'->>'folded')::boolean and c > 0 then
        e := e || jsonb_build_object('count', c, 'calories', c * coalesce(public._lm_num(e->>'perUnitCal'), 0), 'protein', c * coalesce(public._lm_num(e->>'perUnitProtein'), 0), 'updatedAt', v_now)
             || case when tbl = 'gym_water_entries' then jsonb_build_object('volumeMl', c * coalesce(public._lm_num(e->>'perUnitMl'), 0)) else '{}'::jsonb end;
      else e := e || jsonb_build_object('_deleted', true, 'updatedAt', v_now); end if;
      if tbl = 'gym_water_entries' then update public.gym_water_entries set data = e, updated_at = now() where user_id = v_owner and record_key = u->'gym'->>'key';
      else update public.gym_nutrition_entries set data = e, updated_at = now() where user_id = v_owner and record_key = u->'gym'->>'key'; end if;
    end if;
  end if;
  if u->>'leftover' is not null then
    update public.pal_larder set data = data || jsonb_build_object('_deleted', true, 'updated_at', v_now, 'by', 'claude') where user_id = v_owner and record_key = u->>'leftover';
  end if;
  update public.pal_larder set data = v_tx || jsonb_build_object('status', 'undone', 'updated_at', v_now) where user_id = v_owner and record_key = v_txk;
  return jsonb_build_object('ref', p_ref, 'undone', true);
end $f$;


revoke all on function public.larder_log_meal(text, date, text, text, text, text, text, numeric, jsonb, jsonb, jsonb, text, text) from public, anon;
grant execute on function public.larder_log_meal(text, date, text, text, text, text, text, numeric, jsonb, jsonb, jsonb, text, text) to authenticated;
