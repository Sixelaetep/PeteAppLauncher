-- LARDER-005 follow-up 4 (22 Dec 2026). In-place text fixes to larder_import_confirm and larder_undo_import; same signatures and grants; safe to re-run.
-- 1 "Tick it off" under Shopping lines to check is saved on the draft line as closeShop:true; Add to stock then closes the list line exactly like an accepted swap (ticked, importClosed, importBefore, importDone), so the app's Add ticked to stock never adds that item again.
-- 2 undo only restores shopping lines that still carry this import's markers; a line Pete changed himself (unticked, edited, deleted or bought through Add ticked to stock) is left alone.
-- Undo: 023-rollback-larder-import-tick-it-off.sql.
do $m$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'larder_import_confirm';
  if position('closeShop' in d) = 0 then
    d := replace(d, $o$          if ln->>'substitutedFor' is not null then$o$, $o$          if ln->>'substitutedFor' is not null or coalesce((ln->>'closeShop')::boolean, false) then$o$);
    execute d;
  end if;
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'larder_undo_import';
  if position($o$if r is not null and r->>'importRef' = p_ref then$o$ in d) = 0 then
    d := replace(d, $o$if r is not null and (not coalesce((r->>'_deleted')::boolean, false) or r->>'importRef' = p_ref) then$o$, $o$if r is not null and r->>'importRef' = p_ref then$o$);
    execute d;
  end if;
end $m$;
