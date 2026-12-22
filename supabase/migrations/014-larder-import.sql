-- LARDER-005 (22 Dec 2026). Import shop for chat: larder_import_draft, larder_import_confirm, larder_undo_import, view larder_import_v.
-- Pete approved 22 Dec 17:02 (layout A, Add date tag) after Food & Recipes' shape check. Spec: project files larder/import-shop-record-shape.md (Revision 2).
-- Additive only: no table, column or policy changes. Two new record families in pal_larder: import_<ref> (one draft/done record per shop) and shopwords_<shopslug> (remembered receipt wording).
-- New optional field on item_ records created by an import: noDate (true when added without a date), importRef, boughtOn. Safe to re-run. Undo: 015-rollback-larder-import.sql.
-- Rules as larder_log_meal: one transaction, owner looked up in the database (never a parameter, never in the repo), no anon access, repeat of a done ref returns the first result with repeat:true.

create or replace function public._imp_norm(t text) returns text language sql immutable as
$$ select lower(regexp_replace(trim(coalesce(t, '')), '\s+', ' ', 'g')) $$;

-- unit family and amount in a base unit, so g and kg (or ml and l) compare; anything else compares only with itself ('' means each)
create or replace function public._imp_base(q numeric, u text) returns jsonb language sql immutable as
$$ select case lower(trim(coalesce(u, '')))
     when 'g' then jsonb_build_object('fam', 'mass', 'v', q) when 'kg' then jsonb_build_object('fam', 'mass', 'v', q * 1000)
     when 'ml' then jsonb_build_object('fam', 'vol', 'v', q) when 'l' then jsonb_build_object('fam', 'vol', 'v', q * 1000)
     when '' then jsonb_build_object('fam', 'each', 'v', q)
     else jsonb_build_object('fam', lower(trim(u)), 'v', q) end $$;

-- fills the listed fields of a line from a source record where the line has nothing; returns the line
create or replace function public._imp_fill(ln jsonb, src jsonb, fields text[]) returns jsonb language plpgsql immutable as $f$
declare f text;
begin
  if src is null then return ln; end if;
  foreach f in array fields loop
    if nullif(trim(coalesce(ln->>f, '')), '') is null and src->f is not null and src->f not in ('null'::jsonb, '""'::jsonb, '[]'::jsonb) then
      ln := ln || jsonb_build_object(f, src->f);
    end if;
  end loop;
  return ln;
end $f$;

create or replace function public._imp_addguess(ln jsonb, f text) returns jsonb language sql immutable as
$$ select case when coalesce(ln->'guess', '[]'::jsonb) @> to_jsonb(f) then ln
       else ln || jsonb_build_object('guess', coalesce(ln->'guess', '[]'::jsonb) || to_jsonb(f)) end $$;

-- a done import of the same shop and date whose receipt lines mostly match (80% or more); returns its ref or null
create or replace function public._imp_duplicate(p_owner uuid, p_key text, p_shop text, p_date text, p_lines jsonb) returns text language plpgsql stable as $f$
declare o record; mine text[]; theirs text[]; common int; big int;
begin
  select coalesce(array_agg(public._imp_norm(l->>'receiptText')), '{}') into mine from jsonb_array_elements(p_lines) l where not coalesce((l->>'skip')::boolean, false);
  if coalesce(array_length(mine, 1), 0) = 0 then return null; end if;
  for o in select record_key, data from public.pal_larder where user_id = p_owner and record_key like 'import\_%' and record_key <> p_key
      and data->>'status' = 'done' and public._imp_norm(data->>'shop') = public._imp_norm(p_shop) and data->>'date' = p_date loop
    select coalesce(array_agg(public._imp_norm(l->>'receiptText')), '{}') into theirs from jsonb_array_elements(o.data->'lines') l where not coalesce((l->>'skip')::boolean, false);
    select count(*) into common from (select unnest(mine) intersect select unnest(theirs)) c;
    big := greatest(array_length(mine, 1), coalesce(array_length(theirs, 1), 0));
    if big > 0 and common::numeric / big >= 0.8 then return substr(o.record_key, 8); end if;
  end loop;
  return null;
end $f$;

-- ── draft: chat writes (or redrafts) the import; Larder shows only the gaps ──
create or replace function public.larder_import_draft(
  p_ref text, p_shop text, p_date date, p_source text, p_lines jsonb, p_replace boolean default false, p_if_updated_at text default null
) returns jsonb language plpgsql as $f$
declare
  v_owner uuid := public.larder_owner();
  v_now text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_key text := 'import_' || p_ref;
  v_allowed text[] := array['receiptText','name','brand','qty','unit','packSize','packUnit','loc','aisle','kind','dateKind','date','dateEst','guess','skip','skipReason','shopKey','copyFrom',
    'kcalPerUnit','proteinPerUnit','aka','std','softDate','question','substitutedFor','subAccepted','note','noDate','seen'];
  v_old jsonb; v_oldmap jsonb := '{}'; v_occ jsonb; o jsonb; it jsonb; ln jsonb; k text; nrm text; oc int; okey text; ol jsonb; ed jsonb; g jsonb; f text;
  v_out jsonb := '[]'; v_next int := 1; v_locs text[]; v_words jsonb := '{}'; w jsonb; src jsonb; v_sh jsonb; v_cnt int; v_shelf numeric; v_dup text; v_seen jsonb := '{}';
  v_used jsonb := '{}'; v_rec jsonb; v_sum jsonb; v_nd int := 0; v_nc int := 0; v_sk int := 0; v_ml int := 0; v_unit text; v_dk text; v_loc text;
begin
  if v_owner is null then raise exception 'larder owner not found'; end if;
  if p_ref is null or p_ref !~ '^[A-Za-z0-9._-]{3,60}$' then raise exception 'p_ref must be 3-60 letters, digits, . _ -'; end if;
  if nullif(trim(coalesce(p_shop, '')), '') is null then raise exception 'p_shop is required'; end if;
  if p_date is null then raise exception 'p_date is required'; end if;
  if p_source not in ('receipt', 'email', 'other') then raise exception 'p_source must be receipt, email or other'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'p_lines must be a non-empty array'; end if;
  perform pg_advisory_xact_lock(hashtext(v_key));
  select data into v_old from public.pal_larder where user_id = v_owner and record_key = v_key for update;
  if v_old is not null then
    if v_old->>'status' = 'done' then return coalesce(v_old->'summary', '{}'::jsonb) || '{"repeat": true}'::jsonb; end if;
    if v_old->>'status' = 'discarded' then raise exception 'import % was discarded; use a new ref', p_ref; end if;
    if p_if_updated_at is not null and v_old->>'updated_at' is distinct from p_if_updated_at then raise exception 'import % changed since you read it (updated_at is now %)', p_ref, v_old->>'updated_at'; end if;
  end if;
  select coalesce(array_agg(l->>'id'), '{}') into v_locs from public.pal_larder s, jsonb_array_elements(s.data->'locations') l where s.user_id = v_owner and s.record_key = 'settings';
  select data->'map' into v_words from public.pal_larder where user_id = v_owner and record_key = 'shopwords_' || public._lm_slug(p_shop);
  v_words := coalesce(v_words, '{}'::jsonb);

  -- the old draft's lines, keyed by receipt text and occurrence (never by line number)
  if v_old is not null and not p_replace then
    v_occ := '{}';
    for o in select * from jsonb_array_elements(coalesce(v_old->'lines', '[]'::jsonb)) loop
      nrm := public._imp_norm(o->>'receiptText'); oc := coalesce((v_occ->>nrm)::int, 0) + 1; v_occ := v_occ || jsonb_build_object(nrm, oc);
      v_oldmap := v_oldmap || jsonb_build_object(nrm || '#' || oc, o);
      v_next := greatest(v_next, coalesce((o->>'n')::int, 0) + 1);
    end loop;
  end if;

  v_occ := '{}';
  for it in select * from jsonb_array_elements(p_lines) loop
    for k in select jsonb_object_keys(it) loop
      if k <> all (v_allowed) then raise exception 'unknown line field %', k; end if;
    end loop;
    if nullif(trim(coalesce(it->>'receiptText', '')), '') is null then raise exception 'every line needs receiptText'; end if;
    ln := it;
    nrm := public._imp_norm(ln->>'receiptText'); oc := coalesce((v_occ->>nrm)::int, 0) + 1; v_occ := v_occ || jsonb_build_object(nrm, oc);
    if ln->>'qty' is not null and (public._lm_num(ln->>'qty') is null or public._lm_num(ln->>'qty') <= 0) then raise exception 'qty must be a number above 0 (%)', ln->>'receiptText'; end if;
    if ln->>'packSize' is not null and public._lm_num(ln->>'packSize') is null then raise exception 'packSize must be a number (%)', ln->>'receiptText'; end if;
    if ln->>'dateKind' is not null and ln->>'dateKind' not in ('bestBefore', 'useBy') then raise exception 'dateKind must be bestBefore or useBy'; end if;
    if ln->>'date' is not null and ln->>'date' !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'date must be yyyy-mm-dd (%)', ln->>'receiptText'; end if;
    if ln->>'kind' is not null and ln->>'kind' not in ('food', 'water', 'fuel', 'leftover', 'pet') then raise exception 'unknown kind %', ln->>'kind'; end if;
    if ln->>'loc' is not null and ln->>'loc' <> all (v_locs) then raise exception 'unknown place % (%)', ln->>'loc', ln->>'receiptText'; end if;
    ln := ln - 'guess' || jsonb_build_object('guess', coalesce(it->'guess', '[]'::jsonb));

    -- remembered wording for this shop (written at Add to stock, from Pete's final values)
    w := v_words->nrm;
    ln := public._imp_fill(ln, w, array['name','brand','unit','packSize','packUnit','loc','aisle','kind','dateKind','aka','std','softDate']);
    if w is not null and (w->>'skip')::boolean is true and ln->>'skip' is null then ln := ln || '{"skip": true}'::jsonb; end if;
    v_shelf := public._lm_num(w->>'shelfDays');

    -- the newest earlier stock record with the same name and unit (used-up ones included), same brand preferred; unit follows that item, never converted back
    src := null; v_unit := coalesce(ln->>'unit', '');
    if nullif(trim(coalesce(ln->>'name', '')), '') is not null and not coalesce((ln->>'skip')::boolean, false) then
      select i.data into src from public.pal_larder i
        where i.user_id = v_owner and i.record_key like 'item\_%' and i.record_key not like 'item\_imp\_' || p_ref || '\_%'
          and public._imp_norm(i.data->>'name') = public._imp_norm(ln->>'name') and public._imp_norm(coalesce(i.data->>'unit', '')) = public._imp_norm(v_unit)
        order by (public._imp_norm(i.data->>'brand') = public._imp_norm(ln->>'brand')) desc, i.data->>'boughtOn' desc nulls last, i.updated_at desc limit 1;
      if src is not null then
        if nullif(trim(coalesce(ln->>'packSize', '')), '') is null and public._lm_num(src->>'packSize') is not null then
          ln := public._imp_fill(ln, src, array['packSize', 'packUnit']); ln := public._imp_addguess(public._imp_addguess(ln, 'packSize'), 'packUnit');
        end if;
        ln := public._imp_fill(ln, src, array['aka','std','softDate','loc','aisle','kind','kcalPerUnit','proteinPerUnit']);
        ln := ln || jsonb_build_object('copyFrom', src->>'id');
      elsif exists (select 1 from public.pal_larder i where i.user_id = v_owner and i.record_key like 'item\_%' and public._imp_norm(i.data->>'name') = public._imp_norm(ln->>'name')) and nullif(ln->>'question', '') is null then
        ln := ln || jsonb_build_object('question', 'You hold ' || ln->>'name' || ' in a different unit from "' || v_unit || '": check the unit and size');
      end if;
    end if;
    if ln->>'loc' is null then ln := public._imp_addguess(ln || '{"loc": "cupboard"}'::jsonb, 'loc'); end if;
    if ln->>'kind' is null then ln := ln || '{"kind": "food"}'::jsonb; end if;
    if ln->>'dateKind' is null then ln := ln || '{"dateKind": "bestBefore"}'::jsonb; end if;
    if nullif(ln->>'date', '') is null and v_shelf is not null and not coalesce((ln->>'skip')::boolean, false) then
      ln := ln || jsonb_build_object('date', (p_date + v_shelf::int)::text, 'dateEst', true); ln := public._imp_addguess(ln, 'date');
    end if;

    -- the shopping line it matches: given, or the one open line with the same name
    if ln->>'shopKey' is not null then
      if not exists (select 1 from public.pal_larder where user_id = v_owner and record_key = ln->>'shopKey' and ln->>'shopKey' like 'shop\_%' and coalesce((data->>'_deleted')::boolean, false) = false) then raise exception 'unknown shopping line %', ln->>'shopKey'; end if;
    elsif nullif(trim(coalesce(ln->>'name', '')), '') is not null and not coalesce((ln->>'skip')::boolean, false) and ln->>'substitutedFor' is null then
      select count(*), min(record_key) into v_cnt, okey from public.pal_larder where user_id = v_owner and record_key like 'shop\_%'
        and coalesce((data->>'_deleted')::boolean, false) = false and not coalesce((data->>'ticked')::boolean, false) and public._imp_norm(data->>'name') = public._imp_norm(ln->>'name');
      if v_cnt = 1 then ln := ln || jsonb_build_object('shopKey', okey); end if;
    end if;
    if ln->>'substitutedFor' is not null and not exists (select 1 from public.pal_larder where user_id = v_owner and record_key = ln->>'substitutedFor' and ln->>'substitutedFor' like 'shop\_%') then raise exception 'unknown shopping line %', ln->>'substitutedFor'; end if;

    -- merge with Pete's edits from the old draft
    ol := v_oldmap->(nrm || '#' || oc);
    if ol is not null then
      v_used := v_used || jsonb_build_object(nrm || '#' || oc, true);
      ed := coalesce(ol->'edited', '[]'::jsonb);
      ln := ln || jsonb_build_object('n', ol->'n');
      for f in select jsonb_array_elements_text(ed) loop
        if ol->f is not null then ln := ln || jsonb_build_object(f, ol->f); else ln := ln - f; end if;
      end loop;
      -- a value that was known (not a guess) is never replaced by a guess
      for f in select jsonb_array_elements_text(ln->'guess') loop
        if ol->f is not null and ol->f <> 'null'::jsonb and not coalesce(ol->'guess', '[]'::jsonb) @> to_jsonb(f) and not ed @> to_jsonb(f) then ln := ln || jsonb_build_object(f, ol->f); ln := ln || jsonb_build_object('guess', (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(ln->'guess') x where x <> to_jsonb(f))); end if;
      end loop;
      if ed <> '[]'::jsonb then ln := ln || jsonb_build_object('edited', ed); end if;
      if ol->>'seen' is not null then ln := ln || jsonb_build_object('seen', ol->'seen'); end if;
    else
      ln := ln || jsonb_build_object('n', v_next); v_next := v_next + 1;
    end if;
    v_out := v_out || jsonb_build_array(jsonb_strip_nulls(ln));
  end loop;
  -- edited lines the redraft no longer has are kept and flagged
  if v_old is not null and not p_replace then
    for okey, ol in select * from jsonb_each(v_oldmap) loop
      if not (v_used ? okey) and coalesce(ol->'edited', '[]'::jsonb) <> '[]'::jsonb then v_out := v_out || jsonb_build_array(ol || '{"dropped": true}'::jsonb); end if;
    end loop;
  end if;

  v_dup := public._imp_duplicate(v_owner, v_key, p_shop, p_date::text, v_out);
  for ln in select * from jsonb_array_elements(v_out) loop
    if coalesce((ln->>'skip')::boolean, false) then v_sk := v_sk + 1; continue; end if;
    if nullif(ln->>'date', '') is null and not coalesce((ln->>'noDate')::boolean, false) then v_nd := v_nd + 1; end if;
    if nullif(ln->>'question', '') is not null or nullif(trim(coalesce(ln->>'name', '')), '') is null or ln->>'qty' is null or coalesce(ln->'guess', '[]'::jsonb) ? 'name' or coalesce((ln->>'dropped')::boolean, false) then v_nc := v_nc + 1; end if;
    if ln->>'shopKey' is not null then v_ml := v_ml + 1; end if;
  end loop;
  v_sum := jsonb_strip_nulls(jsonb_build_object('ref', p_ref, 'repeat', false, 'status', 'draft', 'shop', p_shop, 'date', p_date::text, 'lines', jsonb_array_length(v_out),
    'needDate', v_nd, 'needCheck', v_nc, 'skipped', v_sk, 'matchedToList', v_ml, 'duplicateOf', v_dup));
  v_rec := jsonb_strip_nulls(jsonb_build_object('id', v_key, 'type', 'import', 'v', 1, 'status', 'draft', 'shop', p_shop, 'date', p_date::text, 'source', p_source,
    'by', 'claude', 'at', coalesce(v_old->>'at', v_now), 'updated_at', v_now, 'lines', v_out, 'duplicateOf', v_dup, 'draftSummary', v_sum))
    || case when v_old->>'undone' = 'true' then jsonb_build_object('undone', true, 'lastUndoAt', v_old->'lastUndoAt') else '{}'::jsonb end;
  insert into public.pal_larder (user_id, record_key, data) values (v_owner, v_key, v_rec)
    on conflict (user_id, record_key) do update set data = excluded.data;
  return v_sum;
end $f$;

-- ── confirm: the "Add to stock" step ──
create or replace function public.larder_import_confirm(p_ref text, p_allow_duplicate boolean default false) returns jsonb language plpgsql as $f$
declare
  v_owner uuid := public.larder_owner();
  v_now text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_key text := 'import_' || p_ref;
  v_rec jsonb; ln jsonb; v_locs text[]; v_bad jsonb := '[]'; v_dup text; v_ikey text; v_item jsonb; v_exist jsonb; v_dk text; v_loc_type text; v_keep numeric; v_srcitem jsonb;
  v_items jsonb := '[]'; v_undo_items jsonb := '[]'; v_undo_shop jsonb := '[]'; v_check jsonb := '[]'; v_lines jsonb := '[]'; v_words jsonb; v_wkey text; v_map jsonb := '{}'; v_w jsonb;
  v_tgt text; v_s jsonb; v_sb jsonb; v_lb jsonb; v_ticked int := 0; v_reduced int := 0; v_added int := 0; v_nodate int := 0; v_skipped int := 0; v_sum jsonb; v_shelf int; v_qty numeric; v_left numeric;
  v_guess jsonb; f text; v_known text[];
begin
  if v_owner is null then raise exception 'larder owner not found'; end if;
  perform pg_advisory_xact_lock(hashtext(v_key));
  select data into v_rec from public.pal_larder where user_id = v_owner and record_key = v_key for update;
  if v_rec is null then raise exception 'no import %', p_ref; end if;
  if v_rec->>'status' = 'done' then return coalesce(v_rec->'summary', '{}'::jsonb) || '{"repeat": true}'::jsonb; end if;
  if v_rec->>'status' <> 'draft' then raise exception 'import % is %, not a draft', p_ref, v_rec->>'status'; end if;
  select coalesce(array_agg(l->>'id'), '{}') into v_locs from public.pal_larder s, jsonb_array_elements(s.data->'locations') l where s.user_id = v_owner and s.record_key = 'settings';
  v_dup := public._imp_duplicate(v_owner, v_key, v_rec->>'shop', v_rec->>'date', v_rec->'lines');
  if v_dup is not null and not p_allow_duplicate then raise exception 'looks like import % (same shop, date and mostly the same lines): pass p_allow_duplicate := true to add it anyway', v_dup; end if;

  -- every line that goes into stock needs a name, an amount and a known place; the whole call is rejected otherwise
  for ln in select * from jsonb_array_elements(v_rec->'lines') loop
    if coalesce((ln->>'skip')::boolean, false) or coalesce((ln->>'dropped')::boolean, false) then continue; end if;
    if nullif(trim(coalesce(ln->>'name', '')), '') is null or public._lm_num(ln->>'qty') is null or public._lm_num(ln->>'qty') <= 0 or ln->>'loc' is null or ln->>'loc' <> all (v_locs) then
      v_bad := v_bad || to_jsonb(coalesce(ln->>'receiptText', '?'));
    end if;
  end loop;
  if jsonb_array_length(v_bad) > 0 then raise exception 'lines missing a name, an amount or a known place: %', v_bad::text; end if;

  select data->'map' into v_words from public.pal_larder where user_id = v_owner and record_key = 'shopwords_' || public._lm_slug(v_rec->>'shop');
  v_map := coalesce(v_words, '{}'::jsonb);

  for ln in select * from jsonb_array_elements(v_rec->'lines') loop
    if coalesce((ln->>'dropped')::boolean, false) then v_lines := v_lines || jsonb_build_array(ln); continue; end if;
    if coalesce((ln->>'skip')::boolean, false) then
      v_skipped := v_skipped + 1; v_lines := v_lines || jsonb_build_array(ln);
      if coalesce(ln->>'skipReason', 'non-food') = 'non-food' then v_map := v_map || jsonb_build_object(public._imp_norm(ln->>'receiptText'), jsonb_build_object('skip', true)); end if;
      continue;
    end if;
    v_ikey := 'item_imp_' || p_ref || '_' || (ln->>'n');
    v_qty := public._lm_num(ln->>'qty');
    v_dk := coalesce(ln->>'dateKind', 'bestBefore');
    select l->>'type' into v_loc_type from public.pal_larder s, jsonb_array_elements(s.data->'locations') l where s.user_id = v_owner and s.record_key = 'settings' and l->>'id' = ln->>'loc' limit 1;
    -- keepMin: the low-stock check alerts once per record that carries it, so copy it only when no other live pack of this name and unit has one (boxes compare per record)
    v_keep := null;
    if ln->>'copyFrom' is not null then
      select data into v_srcitem from public.pal_larder where user_id = v_owner and record_key = ln->>'copyFrom';
      v_keep := public._lm_num(v_srcitem->>'keepMin');
      if v_keep is not null and (v_keep <= 0 or (coalesce(v_loc_type, '') <> 'box' and exists (select 1 from public.pal_larder i where i.user_id = v_owner and i.record_key like 'item\_%'
          and i.record_key <> v_ikey and coalesce((i.data->>'_deleted')::boolean, false) = false and public._imp_norm(i.data->>'name') = public._imp_norm(ln->>'name')
          and public._imp_norm(coalesce(i.data->>'unit', '')) = public._imp_norm(coalesce(ln->>'unit', '')) and coalesce(public._lm_num(i.data->>'keepMin'), 0) > 0))) then v_keep := null; end if;
    end if;
    v_item := jsonb_strip_nulls(jsonb_build_object('id', v_ikey, 'name', ln->>'name', 'brand', coalesce(ln->>'brand', ''), 'qty', v_qty, 'unit', coalesce(ln->>'unit', ''), 'loc', ln->>'loc',
      'aisle', ln->>'aisle', 'kind', coalesce(ln->>'kind', 'food'), 'packSize', public._lm_num(ln->>'packSize'), 'packUnit', ln->>'packUnit', 'aka', ln->'aka', 'std', ln->>'std',
      'softDate', case when coalesce((ln->>'softDate')::boolean, false) then true end, 'kcalPerUnit', public._lm_num(ln->>'kcalPerUnit'), 'proteinPerUnit', public._lm_num(ln->>'proteinPerUnit'),
      'keepMin', v_keep, 'boughtOn', v_rec->>'date', 'importRef', p_ref, 'note', nullif(ln->>'note', ''), 'by', 'claude', 'updated_at', v_now));
    if nullif(ln->>'date', '') is not null then
      v_item := v_item || jsonb_build_object(v_dk, ln->>'date');
      if coalesce((ln->>'dateEst')::boolean, false) then v_item := v_item || '{"useByEst": true}'::jsonb; end if;
    else v_item := v_item || '{"noDate": true}'::jsonb; v_nodate := v_nodate + 1; end if;
    insert into public.pal_larder (user_id, record_key, data) values (v_owner, v_ikey, v_item) on conflict (user_id, record_key) do update set data = excluded.data;
    v_items := v_items || to_jsonb(v_ikey); v_undo_items := v_undo_items || jsonb_build_array(jsonb_build_object('itemId', v_ikey, 'added', v_qty)); v_added := v_added + 1;

    -- the shopping line: ticked when the units convert and enough was bought, reduced when less was; a swap only counts once Pete accepted it
    v_tgt := case when ln->>'substitutedFor' is not null then case when coalesce((ln->>'subAccepted')::boolean, false) then ln->>'substitutedFor' end else ln->>'shopKey' end;
    if v_tgt is not null then
      select data into v_s from public.pal_larder where user_id = v_owner and record_key = v_tgt for update;
      if v_s is not null and not coalesce((v_s->>'_deleted')::boolean, false) and not coalesce((v_s->>'ticked')::boolean, false) then
        v_lb := public._imp_base(public._lm_num(v_s->>'qty'), v_s->>'unit'); v_sb := public._imp_base(v_qty, ln->>'unit');
        if public._lm_num(v_s->>'qty') is not null and v_lb->>'fam' = v_sb->>'fam' then
          v_undo_shop := v_undo_shop || jsonb_build_array(jsonb_build_object('key', v_tgt, 'ticked', coalesce((v_s->>'ticked')::boolean, false), 'qty', v_s->'qty', 'itemId', v_s->'itemId'));
          if (v_sb->>'v')::numeric >= (v_lb->>'v')::numeric then
            update public.pal_larder set data = v_s || jsonb_build_object('ticked', true, 'itemId', v_ikey, 'importRef', p_ref, 'updated_at', v_now, 'by', 'claude') where user_id = v_owner and record_key = v_tgt; v_ticked := v_ticked + 1;
          else
            v_left := round(((v_lb->>'v')::numeric - (v_sb->>'v')::numeric) / case when v_lb->>'fam' in ('mass', 'vol') and lower(coalesce(v_s->>'unit', '')) in ('kg', 'l') then 1000 else 1 end, 3);
            update public.pal_larder set data = v_s || jsonb_build_object('qty', v_left, 'importRef', p_ref, 'updated_at', v_now, 'by', 'claude') where user_id = v_owner and record_key = v_tgt; v_reduced := v_reduced + 1;
          end if;
        else
          v_check := v_check || jsonb_build_array(jsonb_build_object('key', v_tgt, 'name', v_s->>'name', 'list', coalesce(v_s->>'qty', '?') || ' ' || coalesce(v_s->>'unit', ''), 'bought', v_qty::text || ' ' || coalesce(ln->>'unit', '')));
          ln := ln || jsonb_build_object('question', 'Check shopping line: ' || coalesce(v_s->>'name', v_tgt) || ' (list says ' || coalesce(v_s->>'qty', '?') || ' ' || coalesce(v_s->>'unit', '') || ', bought ' || v_qty::text || ' ' || coalesce(ln->>'unit', '') || ')');
        end if;
      end if;
    end if;

    -- remembered wording: Pete's final values; a guess he never saw (seen is not true) is left out, dates are never kept, only shelfDays
    v_guess := case when coalesce((ln->>'seen')::boolean, false) then '[]'::jsonb else coalesce(ln->'guess', '[]'::jsonb) end;
    v_w := jsonb_build_object('name', ln->>'name', 'brand', ln->>'brand', 'unit', ln->>'unit', 'packSize', public._lm_num(ln->>'packSize'), 'packUnit', ln->>'packUnit', 'loc', ln->>'loc',
      'aisle', ln->>'aisle', 'kind', ln->>'kind', 'dateKind', v_dk, 'aka', ln->'aka', 'std', ln->>'std', 'softDate', case when coalesce((ln->>'softDate')::boolean, false) then true end);
    for f in select jsonb_array_elements_text(v_guess) loop v_w := v_w - f; end loop;
    v_shelf := null;
    if nullif(ln->>'date', '') is not null and not coalesce((ln->>'dateEst')::boolean, false) and v_dk = 'useBy' and (ln->>'date')::date >= (v_rec->>'date')::date and (ln->>'date')::date - (v_rec->>'date')::date <= 400 then
      v_shelf := (ln->>'date')::date - (v_rec->>'date')::date; v_w := v_w || jsonb_build_object('shelfDays', v_shelf);
    elsif v_map->public._imp_norm(ln->>'receiptText') is not null and v_map->public._imp_norm(ln->>'receiptText')->'shelfDays' is not null then
      v_w := v_w || jsonb_build_object('shelfDays', v_map->public._imp_norm(ln->>'receiptText')->'shelfDays');
    end if;
    v_map := v_map || jsonb_build_object(public._imp_norm(ln->>'receiptText'), jsonb_strip_nulls(v_w));
    v_lines := v_lines || jsonb_build_array(jsonb_strip_nulls(ln));
  end loop;

  if nullif(trim(coalesce(v_rec->>'shop', '')), '') is not null then
    insert into public.pal_larder (user_id, record_key, data) values (v_owner, 'shopwords_' || public._lm_slug(v_rec->>'shop'),
      jsonb_build_object('id', 'shopwords_' || public._lm_slug(v_rec->>'shop'), 'type', 'shopwords', 'v', 1, 'shop', v_rec->>'shop', 'by', 'claude', 'updated_at', v_now, 'map', v_map))
      on conflict (user_id, record_key) do update set data = public.pal_larder.data || jsonb_build_object('map', v_map, 'updated_at', v_now, 'by', 'claude');
  end if;
  v_sum := jsonb_strip_nulls(jsonb_build_object('ref', p_ref, 'repeat', false, 'status', 'done', 'shop', v_rec->>'shop', 'date', v_rec->>'date', 'added', v_added, 'withoutDate', v_nodate, 'skipped', v_skipped,
    'ticked', v_ticked, 'reduced', v_reduced, 'shopCheck', case when jsonb_array_length(v_check) > 0 then v_check end, 'itemKeys', v_items, 'duplicateOf', v_dup));
  update public.pal_larder set data = (v_rec - 'duplicateOf' - 'draftSummary' - 'undone' - 'lastUndoAt') || jsonb_build_object('status', 'done', 'confirmedAt', v_now, 'lines', v_lines, 'summary', v_sum,
    'undo', jsonb_build_object('items', v_undo_items, 'shop', v_undo_shop), 'updated_at', v_now, 'by', 'claude') where user_id = v_owner and record_key = v_key;
  return v_sum;
end $f$;

-- ── undo: takes the stock and the shopping changes back; the import returns to draft with Pete's edits kept, so the same ref can be confirmed again ──
create or replace function public.larder_undo_import(p_ref text) returns jsonb language plpgsql as $f$
declare
  v_owner uuid := public.larder_owner();
  v_now text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_key text := 'import_' || p_ref; v_rec jsonb; a jsonb; r jsonb; v_cur numeric; v_take numeric; v_short jsonb := '[]'; v_n int := 0; i int;
begin
  perform pg_advisory_xact_lock(hashtext(v_key));
  select data into v_rec from public.pal_larder where user_id = v_owner and record_key = v_key for update;
  if v_rec is null or v_rec->>'status' <> 'done' then return jsonb_build_object('ref', p_ref, 'undone', false, 'reason', 'nothing to undo'); end if;
  -- shopping lines first, newest change first, so the earliest "before" wins
  for i in reverse jsonb_array_length(coalesce(v_rec->'undo'->'shop', '[]'::jsonb)) - 1 .. 0 loop
    a := v_rec->'undo'->'shop'->i;
    select data into r from public.pal_larder where user_id = v_owner and record_key = a->>'key' for update;
    if r is not null then
      update public.pal_larder set data = (r - 'itemId' - 'importRef') || jsonb_strip_nulls(jsonb_build_object('ticked', (a->>'ticked')::boolean, 'qty', a->'qty', 'itemId', a->'itemId', 'updated_at', v_now, 'by', 'claude'))
        where user_id = v_owner and record_key = a->>'key';
    end if;
  end loop;
  -- the stock this import added: take back what is still there, never below 0; an item that is all gone is removed
  for a in select * from jsonb_array_elements(coalesce(v_rec->'undo'->'items', '[]'::jsonb)) loop
    select data into r from public.pal_larder where user_id = v_owner and record_key = a->>'itemId' for update;
    if r is not null and not coalesce((r->>'_deleted')::boolean, false) then
      v_cur := coalesce(public._lm_num(r->>'qty'), 0); v_take := least(v_cur, (a->>'added')::numeric);
      if v_take < (a->>'added')::numeric then v_short := v_short || jsonb_build_object('itemId', a->>'itemId', 'name', r->>'name', 'short', round((a->>'added')::numeric - v_take, 3)); end if;
      if v_cur - v_take <= 0 then
        update public.pal_larder set data = r || jsonb_build_object('qty', 0, '_deleted', true, 'updated_at', v_now, 'by', 'claude') where user_id = v_owner and record_key = a->>'itemId';
      else
        update public.pal_larder set data = r || jsonb_build_object('qty', round(v_cur - v_take, 3), 'updated_at', v_now, 'by', 'claude') where user_id = v_owner and record_key = a->>'itemId';
      end if;
      v_n := v_n + 1;
    end if;
  end loop;
  update public.pal_larder set data = (v_rec - 'undo' - 'confirmedAt') || jsonb_build_object('status', 'draft', 'undone', true, 'lastUndoAt', v_now, 'lastUndo', coalesce(v_rec->'summary', '{}'::jsonb), 'updated_at', v_now, 'by', 'claude')
    where user_id = v_owner and record_key = v_key;
  return jsonb_strip_nulls(jsonb_build_object('ref', p_ref, 'undone', true, 'itemsTakenBack', v_n, 'short', case when jsonb_array_length(v_short) > 0 then v_short end));
end $f$;

-- ── chat-only read view: one row per line of draft and done imports ──
create or replace view public.larder_import_v with (security_invoker = true) as
select w.record_key as ref_key, w.data->>'status' as status, w.data->>'shop' as shop, w.data->>'date' as date, (l->>'n')::int as n, l->>'receiptText' as receipt_text,
       l->>'name' as name, l->>'brand' as brand, public._lm_num(l->>'qty') as qty, l->>'unit' as unit, public._lm_num(l->>'packSize') as pack_size, l->>'packUnit' as pack_unit,
       l->>'loc' as loc, l->>'dateKind' as date_kind, l->>'date' as line_date, coalesce((l->>'dateEst')::boolean, false) as date_est, coalesce((l->>'skip')::boolean, false) as skip,
       l->>'question' as question, l->'guess' as guess, l->>'shopKey' as shop_key
from public.pal_larder w, jsonb_array_elements(w.data->'lines') l
where w.record_key like 'import\_%' and w.data->>'status' in ('draft', 'done') and coalesce((w.data->>'_deleted')::boolean, false) = false;

revoke all on function public.larder_import_draft(text, text, date, text, jsonb, boolean, text) from public, anon;
revoke all on function public.larder_import_confirm(text, boolean) from public, anon;
revoke all on function public.larder_undo_import(text) from public, anon;
grant execute on function public.larder_import_draft(text, text, date, text, jsonb, boolean, text) to authenticated;
grant execute on function public.larder_import_confirm(text, boolean) to authenticated;
grant execute on function public.larder_undo_import(text) to authenticated;
revoke all on public.larder_import_v from public, anon;
grant select on public.larder_import_v to authenticated;
