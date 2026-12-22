-- LARDER-005 follow-up (22 Dec 2026). Fixes found by Food & Recipes' test of 014. Replaces text inside the live functions (same signatures, same grants); safe to re-run (a replacement already made is skipped).
-- 1 unit-mismatch question crashed (operator precedence), and blank and "each" now count as the same unit. 2 new shopping is never placed in an emergency box by copy (kitchen place, marked as a guess); keepMin copies only between like places.
-- 3 Pete's typed date wins over an estimate flag; 4 a field Pete edited is never treated as a guess, so it is remembered; 5 impossible dates are rejected at draft and at confirm; 6 a shopping line closes when 90% or more was bought.
-- Also: carrier bags, refunds and discounts are remembered as skipped for the shop (anything except a declined substitution). Undo: 017-rollback-larder-import-fixes.sql (restores the 014 text).

create or replace function public._imp_unit(u text) returns text language sql immutable as
$$ select case when public._imp_norm(u) = 'each' then '' else public._imp_norm(u) end $$;
create or replace function public._imp_isdate(t text) returns boolean language plpgsql immutable as $f$
begin
  if t is null or t !~ '^\d{4}-\d{2}-\d{2}$' then return false; end if;
  return to_char(t::date, 'YYYY-MM-DD') = t;
exception when others then return false;
end $f$;

do $m$
declare d text; r record;
begin
  for r in select * from (values
    ('larder_import_draft', $o$'You hold ' || ln->>'name' || ' in a different unit$o$, $n$'You hold ' || (ln->>'name') || ' in a different unit$n$),
    ('larder_import_draft', $o$public._imp_norm(coalesce(i.data->>'unit', '')) = public._imp_norm(v_unit)$o$, $n$public._imp_unit(i.data->>'unit') = public._imp_unit(v_unit)$n$),
    ('larder_import_draft', $o$if ln->>'date' is not null and ln->>'date' !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'date must be yyyy-mm-dd (%)', ln->>'receiptText'; end if;$o$,
       $n$if ln->>'date' is not null and not public._imp_isdate(ln->>'date') then raise exception 'date % is not a real yyyy-mm-dd date (%)', ln->>'date', ln->>'receiptText'; end if;$n$),
    ('larder_import_draft', $o$    if ln->>'loc' is null then ln := public._imp_addguess(ln || '{"loc": "cupboard"}'::jsonb, 'loc'); end if;$o$,
       $n$    if ln->>'loc' is not null and it->>'loc' is null and exists (select 1 from public.pal_larder s, jsonb_array_elements(s.data->'locations') l where s.user_id = v_owner and s.record_key = 'settings' and l->>'id' = ln->>'loc' and l->>'type' = 'box') then ln := ln - 'loc'; end if;
    if ln->>'loc' is null then ln := public._imp_addguess(ln || jsonb_build_object('loc', coalesce((select l->>'id' from public.pal_larder s, jsonb_array_elements(s.data->'locations') l where s.user_id = v_owner and s.record_key = 'settings' and l->>'type' = 'cupboard' order by (l->>'id' = 'cupboard') desc limit 1), 'cupboard')), 'loc'); end if;$n$),
    ('larder_import_draft', $o$      end loop;
      for f in select jsonb_array_elements_text(ln->'guess') loop$o$,
       $n$      end loop;
      if ed ? 'date' and not (ed ? 'dateEst') then ln := ln - 'dateEst'; end if;
      ln := ln || jsonb_build_object('guess', (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(coalesce(ln->'guess', '[]'::jsonb)) x where not (ed @> jsonb_build_array(x))));
      for f in select jsonb_array_elements_text(ln->'guess') loop$n$),
    ('larder_import_confirm', $o$if coalesce(ln->>'skipReason', 'non-food') = 'non-food' then$o$, $n$if coalesce(ln->>'skipReason', 'non-food') <> 'not accepted' then$n$),
    ('larder_import_confirm', $o$public._lm_num(ln->>'qty') <= 0 or ln->>'loc' is null or ln->>'loc' <> all (v_locs) then$o$,
       $n$public._lm_num(ln->>'qty') <= 0 or ln->>'loc' is null or ln->>'loc' <> all (v_locs) or (nullif(ln->>'date', '') is not null and not public._imp_isdate(ln->>'date')) then$n$),
    ('larder_import_confirm', $o$lines missing a name, an amount or a known place: %$o$, $n$lines missing a name, an amount, a known place or a real date: %$n$),
    ('larder_import_confirm', $o$      v_keep := public._lm_num(v_srcitem->>'keepMin');$o$,
       $n$      v_keep := public._lm_num(v_srcitem->>'keepMin');
      if (coalesce((select l->>'type' from public.pal_larder s, jsonb_array_elements(s.data->'locations') l where s.user_id = v_owner and s.record_key = 'settings' and l->>'id' = v_srcitem->>'loc' limit 1), '') = 'box') is distinct from (coalesce(v_loc_type, '') = 'box') then v_keep := null; end if;$n$),
    ('larder_import_confirm', $o$public._imp_norm(coalesce(i.data->>'unit', '')) = public._imp_norm(coalesce(ln->>'unit', ''))$o$, $n$public._imp_unit(i.data->>'unit') = public._imp_unit(ln->>'unit')$n$),
    ('larder_import_confirm', $o$if (v_sb->>'v')::numeric >= (v_lb->>'v')::numeric then$o$, $n$if (v_sb->>'v')::numeric >= 0.9 * (v_lb->>'v')::numeric then$n$),
    ('larder_import_confirm', $o$v_guess := case when coalesce((ln->>'seen')::boolean, false) then '[]'::jsonb else coalesce(ln->'guess', '[]'::jsonb) end;$o$,
       $n$v_guess := case when coalesce((ln->>'seen')::boolean, false) then '[]'::jsonb else (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(coalesce(ln->'guess', '[]'::jsonb)) x where not (coalesce(ln->'edited', '[]'::jsonb) @> jsonb_build_array(x))) end;$n$)
  ) as t(fn, o, n) loop
    select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = r.fn;
    if position(r.o in d) > 0 then execute replace(d, r.o, r.n); end if;
  end loop;
end $m$;
