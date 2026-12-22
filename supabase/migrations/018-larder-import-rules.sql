-- LARDER-005 follow-up 2 (22 Dec 2026). From Food & Recipes' retest of 016 and the interrupted-save review. In-place text fixes to larder_import_draft, larder_import_confirm and larder_undo_import (same signatures, same grants); safe to re-run.
-- 1 only non-food skips (bags, discounts, vouchers) are remembered for a shop, never refunds, "skipped by you" or skips with no reason, and a remembered food is never overwritten by a skip.
-- 2 an edit Pete made (unit, quantity, place...) is applied BEFORE the earlier-item lookup on a redraft, so a corrected unit finds the stock already held (fridge, kcal, protein).
-- 3 an edited date with no edited estimate flag is never labelled an estimate. 4 a cut-off or repeated Add to stock never applies a shopping change twice or resets stock already saved: shopping lines keep their own importBefore values, and an item already saved by this import is left alone.
-- Undo: 019-rollback-larder-import-rules.sql (re-run the 014 and 016 text).

do $m$
declare d text; r record;
begin
  for r in select * from (values
    ('larder_import_confirm', $o$if coalesce(ln->>'skipReason', 'non-food') <> 'not accepted' then v_map := v_map || jsonb_build_object(public._imp_norm(ln->>'receiptText'), jsonb_build_object('skip', true)); end if;$o$,
       $n$if lower(coalesce(ln->>'skipReason', '')) in ('non-food', 'carrier bag', 'bag', 'discount', 'multi-buy', 'multibuy', 'voucher') and not coalesce((v_map->public._imp_norm(ln->>'receiptText')) ? 'name', false) then v_map := v_map || jsonb_build_object(public._imp_norm(ln->>'receiptText'), jsonb_build_object('skip', true)); end if;$n$),
    ('larder_import_draft', $o$    ln := ln - 'guess' || jsonb_build_object('guess', coalesce(it->'guess', '[]'::jsonb));$o$,
       $n$    ln := ln - 'guess' || jsonb_build_object('guess', coalesce(it->'guess', '[]'::jsonb));
    ol := v_oldmap->(nrm || '#' || oc);
    if ol is not null then
      for f in select jsonb_array_elements_text(coalesce(ol->'edited', '[]'::jsonb)) loop
        if ol->f is not null and ol->f <> 'null'::jsonb then ln := ln || jsonb_build_object(f, ol->f); end if;
      end loop;
    end if;$n$),
    ('larder_import_confirm', $o$    v_dk := coalesce(ln->>'dateKind', 'bestBefore');$o$,
       $n$    if coalesce(ln->'edited', '[]'::jsonb) ? 'date' and not (coalesce(ln->'edited', '[]'::jsonb) ? 'dateEst') then ln := ln - 'dateEst'; end if;
    v_dk := coalesce(ln->>'dateKind', 'bestBefore');$n$),
    ('larder_import_confirm', $o$insert into public.pal_larder (user_id, record_key, data) values (v_owner, v_ikey, v_item) on conflict (user_id, record_key) do update set data = excluded.data;$o$,
       $n$insert into public.pal_larder (user_id, record_key, data) values (v_owner, v_ikey, v_item) on conflict (user_id, record_key) do update set data = excluded.data
      where not (public.pal_larder.data->>'importRef' = p_ref and coalesce((public.pal_larder.data->>'_deleted')::boolean, false) = false);$n$),
    ('larder_import_confirm', $o$      if v_s is not null and not coalesce((v_s->>'_deleted')::boolean, false) and not coalesce((v_s->>'ticked')::boolean, false) then$o$,
       $n$      if v_s is not null and v_s->>'importRef' = p_ref and v_s->'importBefore' is not null then
        v_undo_shop := v_undo_shop || jsonb_build_array((v_s->'importBefore') || jsonb_build_object('key', v_tgt));
        if coalesce((v_s->>'ticked')::boolean, false) then v_ticked := v_ticked + 1; else v_reduced := v_reduced + 1; end if;
      elsif v_s is not null and not coalesce((v_s->>'_deleted')::boolean, false) and not coalesce((v_s->>'ticked')::boolean, false) then$n$),
    ('larder_import_confirm', $o$v_s || jsonb_build_object('ticked', true, 'itemId', v_ikey, 'importRef', p_ref,$o$,
       $n$v_s || jsonb_build_object('ticked', true, 'itemId', v_ikey, 'importRef', p_ref, 'importBefore', jsonb_build_object('ticked', false, 'qty', v_s->'qty', 'itemId', v_s->'itemId'),$n$),
    ('larder_import_confirm', $o$v_s || jsonb_build_object('qty', v_left, 'importRef', p_ref,$o$,
       $n$v_s || jsonb_build_object('qty', v_left, 'importRef', p_ref, 'importBefore', jsonb_build_object('ticked', false, 'qty', v_s->'qty', 'itemId', v_s->'itemId'),$n$),
    ('larder_undo_import', $o$(r - 'itemId' - 'importRef')$o$, $n$(r - 'itemId' - 'importRef' - 'importBefore')$n$)
  ) as t(fn, o, n) loop
    select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = r.fn;
    if position(r.o in d) > 0 then execute replace(d, r.o, r.n); end if;
  end loop;
end $m$;
