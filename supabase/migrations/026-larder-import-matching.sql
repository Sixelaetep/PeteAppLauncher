-- LARDER-005 follow-up 6 (23 Dec 2026, Food & Recipes retest of 024). In-place text fixes to larder_import_draft and larder_import_confirm; same signatures and grants; safe to re-run.
-- 1 draft: the two earlier copies of the hand-tick lookup (one ran before the remembered name was filled in) are removed and the open-line lookup is replaced by ONE matching step that runs after the name is filled in and after a redraft has put back Pete's edits.
--   exactly one ticked candidate in the window -> shopKey; two or more -> a question plus line.shopOptions (the candidate keys) so the app can offer a pick; none, one open line -> shopKey; none and only older/undated ticked lines -> a question plus shopOptions (never matched silently).
--   candidate = live, ticked, same normalised name, and either no import markers or markers from ANOTHER import that did not close it (a line part-bought at an earlier shop and ticked for the rest).
--   window = tick day from shop day - 1 to shop day + 2, where the tick day is the line's tickedAt (the app sets it when it is ticked), else its updated_at (ticks written by chat, older lines).
-- 2 confirm: the same candidate and window rule; closeShop:true (Pete picked the line) closes it whatever the day; outside the window it is left alone with a question.
-- Undo: 027-rollback-larder-import-matching.sql.
do $m$
declare d text; nb text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'larder_import_draft';
  if position('v_tin int' in d) = 0 then
    d := regexp_replace(d, $re$if nullif\(ln->>'shopKey', ''\) is null and nullif\(ln->>'substitutedFor', ''\) is null and not coalesce\(\(ln->>'skip'\)::boolean, false\) and nullif\(ln->>'name', ''\) is not null then[\s\S]*?v_hand_cnt = 1 then ln := ln \|\| jsonb_build_object\('shopKey', v_hand_key\); end if;\s*end if;$re$, '', 'g');
    d := regexp_replace(d, $re$elsif nullif\(trim\(coalesce\(ln->>'name', ''\)\), ''\) is not null and not coalesce\(\(ln->>'skip'\)::boolean, false\) and ln->>'substitutedFor' is null then[\s\S]*?if v_cnt = 1 then ln := ln \|\| jsonb_build_object\('shopKey', okey\); end if;$re$, '');
    nb := $b$    if nullif(ln->>'shopKey', '') is null and nullif(ln->>'substitutedFor', '') is null and not coalesce((ln->>'skip')::boolean, false) and nullif(trim(coalesce(ln->>'name', '')), '') is not null then
      select count(*) filter (where t.cand and t.inwin), min(t.k) filter (where t.cand and t.inwin), count(*) filter (where t.cand and not t.inwin), min(t.td) filter (where t.cand and not t.inwin),
             count(*) filter (where not t.tk), min(t.k) filter (where not t.tk),
             coalesce(jsonb_agg(t.k order by t.k) filter (where t.cand and t.inwin), '[]'::jsonb), coalesce(jsonb_agg(t.k order by t.k) filter (where t.cand and not t.inwin), '[]'::jsonb)
        into v_tin, v_tkey, v_tout, v_tdate, v_oc, v_okey2, v_oin, v_oout
        from (select sl.record_key k, coalesce((sl.data->>'ticked')::boolean, false) tk,
                     (coalesce((sl.data->>'ticked')::boolean, false) and (sl.data->>'importRef' is null or (sl.data->>'importRef' <> p_ref and not coalesce((sl.data->>'importClosed')::boolean, false)))) cand,
                     substr(coalesce(nullif(sl.data->>'tickedAt', ''), sl.data->>'updated_at', ''), 1, 10) td,
                     (substr(coalesce(nullif(sl.data->>'tickedAt', ''), sl.data->>'updated_at', ''), 1, 10) >= to_char(p_date - 1, 'YYYY-MM-DD') and substr(coalesce(nullif(sl.data->>'tickedAt', ''), sl.data->>'updated_at', ''), 1, 10) <= to_char(p_date + 2, 'YYYY-MM-DD')) inwin
                from public.pal_larder sl
               where sl.user_id = v_owner and sl.record_key like 'shop\\_%' and coalesce((sl.data->>'_deleted')::boolean, false) = false
                 and public._imp_norm(sl.data->>'name') = public._imp_norm(ln->>'name')) t;
      if v_tin = 1 then ln := ln || jsonb_build_object('shopKey', v_tkey);
      elsif v_tin > 1 then
        if nullif(ln->>'question', '') is null then ln := ln || jsonb_build_object('question', 'Which "' || (ln->>'name') || '" line was this? ' || v_tin::text || ' lines were ticked around this shop'); end if;
        ln := ln || jsonb_build_object('shopOptions', v_oin);
      elsif v_oc = 1 then ln := ln || jsonb_build_object('shopKey', v_okey2);
      elsif v_oc = 0 and v_tout > 0 then
        if nullif(ln->>'question', '') is null then ln := ln || jsonb_build_object('question', 'There is a ticked "' || (ln->>'name') || '" line from ' || coalesce(nullif(v_tdate, ''), 'an unknown day') || ', outside the days around this shop, so it was not matched. Pick it if it is this one'); end if;
        ln := ln || jsonb_build_object('shopOptions', v_oout);
      end if;
    end if;
    v_out := v_out || jsonb_build_array(jsonb_strip_nulls(ln));$b$;
    d := regexp_replace(d, $re$v_out := v_out \|\| jsonb_build_array\(jsonb_strip_nulls\(ln\)\);$re$, nb);
    d := replace(d, E'declare\n', E'declare\n  v_tin int; v_tkey text; v_tout int; v_tdate text; v_oc int; v_okey2 text; v_oin jsonb; v_oout jsonb;\n');
    execute d;
  end if;

  select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'larder_import_confirm';
  if position('tickedAt' in d) = 0 then
    d := replace(d, $o$elsif coalesce((v_s->>'ticked')::boolean, false) and v_s->>'importRef' is null then   -- ticked by hand while shopping
          if coalesce(v_s->>'updated_at', '') >= to_char((v_rec->>'date')::date - 1, 'YYYY-MM-DD') then$o$,
      $o$elsif coalesce((v_s->>'ticked')::boolean, false) and (v_s->>'importRef' is null or (v_s->>'importRef' <> p_ref and not coalesce((v_s->>'importClosed')::boolean, false))) then   -- ticked by hand while shopping, or part bought at an earlier shop and ticked for the rest
          if coalesce((ln->>'closeShop')::boolean, false) or (substr(coalesce(nullif(v_s->>'tickedAt', ''), v_s->>'updated_at', ''), 1, 10) >= to_char((v_rec->>'date')::date - 1, 'YYYY-MM-DD') and substr(coalesce(nullif(v_s->>'tickedAt', ''), v_s->>'updated_at', ''), 1, 10) <= to_char((v_rec->>'date')::date + 2, 'YYYY-MM-DD')) then$o$);
    d := replace(d, $o$substr(v_s->>'updated_at', 1, 10)$o$, $o$substr(coalesce(nullif(v_s->>'tickedAt', ''), v_s->>'updated_at', ''), 1, 10)$o$);
    d := replace(d, $o$, before this shop, so it was left as it is$o$, $o$, more than a day before or two days after this shop, so it was left as it is$o$);
    execute d;
  end if;
end $m$;
