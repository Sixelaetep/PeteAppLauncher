# Supabase changelog (append only)

| Date | Migration | What | Needed by | Status |
|---|---|---|---|---|
| 15 Dec 2026 | (earlier, not in repo) | RLS own-rows verified on work_planner; truncate/trigger/references revoked | all apps | in place |
| 19 Dec 2026 | 002-server-updated-at-and-index.sql | Server-side updated_at trigger and (user_id, updated_at) index on every sync table | changed-rows pull (pal-shared 1.15.0) | RUN by Pete 19 Dec 2026 (success returned) |
| 19 Dec 2026 | 004-larder-table.sql (rollback 005) | New shared table pal_larder (Pete + Lex, no delete policy), updated_at trigger, indexes | Larder v1.00 / launcher v12.87 | RUN by Claude through the Supabase connector 19 Dec 2026, after Pete said yes (checked: RLS on, 3 policies, trigger present); 44 recipes loaded |
| 22 Dec 2026 | 006-larder-chat-helpers.sql (rollback 007) | Additive only: views larder_stock_v, larder_recipes_v, larder_saved_v; functions larder_log_meal and larder_undo_meal (log a meal: stock, week plan, optional Gym entry, optional leftover, all or nothing, safe to retry); helpers larder_owner, _lm_num, _lm_slug. No table, column or policy changed; execute not granted to anon | No app version (used by Food & Recipes chat through the connector) | RUN by Claude through the Supabase connector 22 Dec 2026, after Pete said yes ("Ok with a"). Verified: tests on temporary records inside rolled-back transactions (normal, swapped, drink, short stock, repeat, undo twice, ref reuse, unknown key rejected), no test rows left, anon has no execute |
| 22 Dec 2026 | 008-larder-out-type.sql (rollback 009) | larder_log_meal replaced by a 13-argument version (old signature dropped): optional p_out_type (restaurant, takeaway, other) and p_where for meals out; larder_undo_meal restores the original meal exactly. Existing calls unchanged. No table, column or policy changed | No app version (used by Food & Recipes chat) | RUN by Claude through the Supabase connector 22 Dec 2026, after Pete said yes (13:14). Verified in rolled-back transactions: confirm a planned out meal keeps gtId/note/where and undo restores it exactly, skipped plus takeaway adds an out meal, unplanned out meal added then removed on undo, bad type and type with cooked rejected, old-style call works, one overload only, anon has no execute |

Earlier history (before this file) is in `PeteAppsChangeLog.md` under the Supabase and PalSync entries.

- 19 Dec 2026: schema exported by Pete and saved as `schema-snapshot.json` (no database change).
- 19 Dec 2026: the schema snapshot was removed from the public repo and now lives in the project's shared folder (`/mnt/project-files/supabase/schema-snapshot.json`). No database change.
