-- LARDER-005 follow-up 3 (22 Dec 2026, Food & Recipes retest of 018). In-place text fixes to larder_import_draft, larder_import_confirm and larder_undo_import; same signatures and grants; safe to re-run.
-- 1 several receipt lines for one shopping line each apply once (importDone lists the receipt lines applied; importBefore keeps the exact original), so 2 x 500 g against 1 kg closes it, 2 tins against 2 closes it, 1 bought + 1 accepted swap closes it, and a repeat or cut-off press still applies nothing twice.
-- 2 an accepted swap closes the original line whatever the units. 3 a line the import closed carries importClosed so the app's Add ticked to stock only clears it (the stock is already added). 4 undo brings back a line the list was cleared of (only if this import closed it).
-- 5 a draft whose substitutedFor is not a real shopping line gets a question. 6 undo of an item Pete has since topped up keeps the leftover (importUndone), and a second confirm adds to it instead of resetting it.
-- Undo: 021-rollback-larder-import-shop-lines.sql.

do $m$
declare d text; r record; s int; e int; nb text;
begin
  -- confirm: whole shopping-line block
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'larder_import_confirm';
  if position('importDone' in d) = 0 then
    s := position('    if v_tgt is not null then' in d); e := position('    v_guess := case' in d);
    nb := $b$    if v_tgt is not null then
      select data into v_s from public.pal_larder where user_id = v_owner and record_key = v_tgt for update;
      if v_s is not null and not coalesce((v_s->>'_deleted')::boolean, false) then
        v_before := case when v_s->>'importRef' = p_ref and v_s->'importBefore' is not null then v_s->'importBefore'
          else jsonb_build_object('ticked', coalesce((v_s->>'ticked')::boolean, false), 'qty', v_s->'qty', 'itemId', v_s->'itemId') end;
        v_done := case when v_s->>'importRef' = p_ref then coalesce(v_s->'importDone', '[]'::jsonb) else '[]'::jsonb end;
        if not exists (select 1 from jsonb_array_elements(v_undo_shop) x where x->>'key' = v_tgt) then
          v_undo_shop := v_undo_shop || jsonb_build_array(v_before || jsonb_build_object('key', v_tgt));
        end if;
        if v_done @> to_jsonb((ln->>'n')::int) then
          if coalesce((v_s->>'ticked')::boolean, false) then v_ticked := v_ticked + 1; else v_reduced := v_reduced + 1; end if;
        elsif v_s->>'importRef' = p_ref and coalesce((v_s->>'ticked')::boolean, false) then
          update public.pal_larder set data = v_s || jsonb_build_object('importDone', v_done || to_jsonb((ln->>'n')::int)) where user_id = v_owner and record_key = v_tgt; v_ticked := v_ticked + 1;
        elsif not coalesce((v_s->>'ticked')::boolean, false) then
          if ln->>'substitutedFor' is not null then
            update public.pal_larder set data = v_s || jsonb_build_object('ticked', true, 'importClosed', true, 'itemId', v_ikey, 'importRef', p_ref, 'importBefore', v_before, 'importDone', v_done || to_jsonb((ln->>'n')::int), 'updated_at', v_now, 'by', 'claude') where user_id = v_owner and record_key = v_tgt; v_ticked := v_ticked + 1;
          elsif public._lm_num(v_s->>'qty') is not null and public._lm_num(v_s->>'qty') > 0 then
            v_lb := public._imp_base(public._lm_num(v_s->>'qty'), v_s->>'unit'); v_sb := public._imp_base(v_qty, ln->>'unit');
            if v_lb->>'fam' = v_sb->>'fam' then
              if (v_sb->>'v')::numeric >= 0.9 * (v_lb->>'v')::numeric then
                update public.pal_larder set data = v_s || jsonb_build_object('ticked', true, 'importClosed', true, 'itemId', v_ikey, 'importRef', p_ref, 'importBefore', v_before, 'importDone', v_done || to_jsonb((ln->>'n')::int), 'updated_at', v_now, 'by', 'claude') where user_id = v_owner and record_key = v_tgt; v_ticked := v_ticked + 1;
              else
                v_left := round(((v_lb->>'v')::numeric - (v_sb->>'v')::numeric) / case when v_lb->>'fam' in ('mass', 'vol') and lower(coalesce(v_s->>'unit', '')) in ('kg', 'l') then 1000 else 1 end, 3);
                update public.pal_larder set data = v_s || jsonb_build_object('qty', v_left, 'importRef', p_ref, 'importBefore', v_before, 'importDone', v_done || to_jsonb((ln->>'n')::int), 'updated_at', v_now, 'by', 'claude') where user_id = v_owner and record_key = v_tgt; v_reduced := v_reduced + 1;
              end if;
            else
              v_check := v_check || jsonb_build_array(jsonb_build_object('key', v_tgt, 'name', v_s->>'name', 'list', coalesce(v_s->>'qty', '?') || ' ' || coalesce(v_s->>'unit', ''), 'bought', v_qty::text || ' ' || coalesce(ln->>'unit', '')));
              ln := ln || jsonb_build_object('question', 'Check shopping line: ' || coalesce(v_s->>'name', v_tgt) || ' (list says ' || coalesce(v_s->>'qty', '?') || ' ' || coalesce(v_s->>'unit', '') || ', bought ' || v_qty::text || ' ' || coalesce(ln->>'unit', '') || ')');
            end if;
          end if;
        end if;
      end if;
    end if;

$b$;
    d := substr(d, 1, s - 1) || nb || substr(d, e);
    d := replace(d, E'declare\n', E'declare\n  v_before jsonb; v_done jsonb; v_ex jsonb;\n');
    -- leftover after an undo: add to it
    d := replace(d, E'    insert into public.pal_larder (user_id, record_key, data) values (v_owner, v_ikey, v_item)',
      E'    select data into v_ex from public.pal_larder where user_id = v_owner and record_key = v_ikey;\n    if v_ex is not null and v_ex->>\'importUndone\' = p_ref and not coalesce((v_ex->>\'_deleted\')::boolean, false) then v_item := v_item || jsonb_build_object(\'qty\', round(coalesce(public._lm_num(v_ex->>\'qty\'), 0) + v_qty, 3)); end if;\n    insert into public.pal_larder (user_id, record_key, data) values (v_owner, v_ikey, v_item)');
    d := replace(d, $o$where not (public.pal_larder.data->>'importRef' = p_ref and$o$, $o$where not (coalesce(public.pal_larder.data->>'importRef', '') = p_ref and$o$);
    execute d;
  end if;

  -- undo: bring back a line the list was cleared of; keep a topped-up leftover marked for the next confirm
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'larder_undo_import';
  if position('importUndone' in d) = 0 then
    d := replace(d, $o$update public.pal_larder set data = (r - 'itemId' - 'importRef' - 'importBefore') ||$o$,
                    $o$update public.pal_larder set data = (case when r->>'importRef' = p_ref then r - '_deleted' else r end - 'itemId' - 'importRef' - 'importBefore' - 'importDone' - 'importClosed') ||$o$);
    d := replace(d, $o$    if r is not null then
      update public.pal_larder set data = (case$o$, $o$    if r is not null and (not coalesce((r->>'_deleted')::boolean, false) or r->>'importRef' = p_ref) then
      update public.pal_larder set data = (case$o$);
    d := replace(d, $o$update public.pal_larder set data = r || jsonb_build_object('qty', round(v_cur - v_take, 3), 'updated_at', v_now, 'by', 'claude')$o$,
                    $o$update public.pal_larder set data = (r - 'importRef') || jsonb_build_object('qty', round(v_cur - v_take, 3), 'importUndone', p_ref, 'updated_at', v_now, 'by', 'claude')$o$);
    execute d;
  end if;

  -- draft: a swap must point at a real shopping line
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'larder_import_draft';
  if position('is not on the list' in d) = 0 then
    d := replace(d, E'    ol := v_oldmap->(nrm || \'#\' || oc);',
      E'    if nullif(ln->>\'substitutedFor\', \'\') is not null and not exists (select 1 from public.pal_larder sl where sl.user_id = v_owner and sl.record_key = ln->>\'substitutedFor\' and sl.record_key like \'shop\\_%\' and coalesce((sl.data->>\'_deleted\')::boolean, false) = false) then\n      ln := ln || jsonb_build_object(\'question\', \'Which shopping line did this replace? (\' || (ln->>\'substitutedFor\') || \' is not on the list)\');\n    end if;\n    ol := v_oldmap->(nrm || \'#\' || oc);');
    execute d;
  end if;
end $m$;
