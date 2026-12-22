-- LARDER-005 follow-up 5 (22 Dec 2026, first real shop: items ticked by hand while shopping were counted twice). In-place text fixes to larder_import_draft and larder_import_confirm; same signatures and grants; safe to re-run.
-- 1 confirm: a draft line whose shopping line is ticked, with no import markers, and was ticked on the shop day or the day before is treated as bought in this shop: closed with the same markers as an accepted swap (importRef, importBefore = ticked, importDone, importClosed), so Add ticked to stock only clears it. Undo restores it as ticked.
-- 2 confirm: a ticked line with no markers that was ticked earlier than that (or has no updated_at) is left exactly as it is, with a check question, so a leftover from an older shop is never closed by mistake. Lines carrying another import's markers are left alone as before.
-- 3 draft: a line with no shopKey is pointed at the one ticked, unmarked shopping line with the same normalised name that was ticked on the shop day or the day before (if exactly one).
-- Undo: 025-rollback-larder-import-hand-ticked.sql.
do $m$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'larder_import_confirm';
  if position('ticked by hand' in d) = 0 then
    d := replace(d, E'        elsif not coalesce((v_s->>\'ticked\')::boolean, false) then\n          if ln->>\'substitutedFor\' is not null or coalesce((ln->>\'closeShop\')::boolean, false) then',
$n$        elsif coalesce((v_s->>'ticked')::boolean, false) and v_s->>'importRef' is null then   -- ticked by hand while shopping
          if coalesce(v_s->>'updated_at', '') >= to_char((v_rec->>'date')::date - 1, 'YYYY-MM-DD') then
            update public.pal_larder set data = v_s || jsonb_build_object('importClosed', true, 'itemId', v_ikey, 'importRef', p_ref, 'importBefore', v_before, 'importDone', v_done || to_jsonb((ln->>'n')::int), 'updated_at', v_now, 'by', 'claude') where user_id = v_owner and record_key = v_tgt; v_ticked := v_ticked + 1;
          else
            v_check := v_check || jsonb_build_array(jsonb_build_object('key', v_tgt, 'name', v_s->>'name', 'list', 'ticked ' || coalesce(nullif(substr(v_s->>'updated_at', 1, 10), ''), 'earlier'), 'bought', v_qty::text || ' ' || coalesce(ln->>'unit', '')));
            ln := ln || jsonb_build_object('question', 'Check shopping line: ' || coalesce(v_s->>'name', v_tgt) || ' was ticked on ' || coalesce(nullif(substr(v_s->>'updated_at', 1, 10), ''), 'an earlier day') || ', before this shop, so it was left as it is');
          end if;
        elsif not coalesce((v_s->>'ticked')::boolean, false) then
          if ln->>'substitutedFor' is not null or coalesce((ln->>'closeShop')::boolean, false) then$n$);
    execute d;
  end if;
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'larder_import_draft';
  if position('v_hand_cnt' in d) = 0 then
    d := replace(d, E'declare\n', E'declare\n  v_hand_cnt int; v_hand_key text;\n');
    d := replace(d, E'    ol := v_oldmap->(nrm || \'#\' || oc);',
$n$    if nullif(ln->>'shopKey', '') is null and nullif(ln->>'substitutedFor', '') is null and not coalesce((ln->>'skip')::boolean, false) and nullif(ln->>'name', '') is not null then
      select count(*), min(sl.record_key) into v_hand_cnt, v_hand_key from public.pal_larder sl
        where sl.user_id = v_owner and sl.record_key like 'shop\_%' and coalesce((sl.data->>'_deleted')::boolean, false) = false and coalesce((sl.data->>'ticked')::boolean, false) = true
          and sl.data->>'importRef' is null and public._imp_norm(sl.data->>'name') = public._imp_norm(ln->>'name') and coalesce(sl.data->>'updated_at', '') >= to_char(p_date - 1, 'YYYY-MM-DD');
      if v_hand_cnt = 1 then ln := ln || jsonb_build_object('shopKey', v_hand_key); end if;
    end if;
    ol := v_oldmap->(nrm || '#' || oc);$n$);
    execute d;
  end if;
end $m$;
