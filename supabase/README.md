# Supabase notes for Pete's apps

`schema-snapshot.json` is the live schema as exported on 19 Dec 2026 by `migrations/000-export-schema.sql` (tables, columns, policies, indexes, function names). Re-run it and replace the file after any database change.

## How the apps use Supabase
- Shared library `pal-shared.js` (`window.PalSync`) talks to the REST API with the signed-in user's token. One table per app area, all with the same shape: `user_id`, `record_key`, `data` (jsonb), `updated_at`. Some tables are shared between users (`shared` option).
- Pull today reads the whole table (pages of 1000) every time; push is PATCH then POST if the row did not exist. Deletes are tombstones (`_deleted: true` inside `data`).
- `pal_contracts`: a small summary per app so the launcher can show current data. `pal_layout`: launcher layout, habits.
- Tables (from `schema-snapshot.json`, taken 19 Dec 2026): 64 in `public`, RLS on for all. 33 use the sync shape (`user_id`, `record_key`, `data`, `updated_at`): gym_exercises, gym_plans, on_budget_entries, gym_sessions, reading_records, pal_music, fortnight_bundles, gym_weight, gym_trainer_notes, gym_pt_sessions, gym_nutrition_targets, gym_saved_meals, ff_settings, ff_squad_cache, ff_score_history, ff_advice_cache, ff_transfer_log, pal_film_tracker, claim_entries, gym_schedule, horizon_records, gym_programs, gym_nutrition_entries, gym_water_entries, gym_saved_water_items, gym_water_targets, gym_fully_logged_days, ff_external_check, ff_manual_lineup, gym_saved_circuits, pal_layout, pal_contracts, work_planner. Largest by rows: pal_film_tracker (about 1800), pal_music (about 1460), on_budget_entries (785), reading_records (422), gym_nutrition_entries (360).
- Not sync-shaped: `events` (Gigs & Trips, 844 rows, own columns), `html_vault_items`, the `pt_*` personal-trainer tables (keyed by `trainer_id`), the `lfc_*` Liverpool data warehouse (filled by server functions; RLS on with no policies, so only server roles can read it), `music_*` refresh state and cache, `ff_api_cache`.
- Edge functions called: `pal-fpl-proxy` (Fantasy data), `pal-lfc-data`.
- Row-level security: all 82 policies are scoped by `auth.uid()` (checked 19 Dec 2026); no open policies. The `pt_*` tables are scoped by `trainer_id`. Truncate, trigger and references privileges revoked for the app role.

## Rules for every thread
1. Any change to tables, policies, triggers, indexes or edge functions gets a numbered file in `migrations/` and an entry in `CHANGELOG.md` in the same release, saying which app version needs it.
2. Pete runs the SQL in the Supabase SQL editor (no connector is attached); Claude never assumes it has been run until Pete says so.
3. Every migration is safe to re-run and has a rollback.
4. Do not store keys or service-role secrets in this repo.

## Findings from the 19 Dec 2026 export
- No triggers exist on any table. A function `update_updated_at()` exists but nothing uses it; migration 002 adds its own `pal_touch_updated_at()` instead.
- Only two tables have an `updated_at` index: `pal_music` (user_id, updated_at) and `horizon_records`. 002 adds the rest.
- Planner row counts are small (work_planner 109, pal_layout 4, pal_contracts 20). Sync cost today is dominated by pal_film_tracker, pal_music, on_budget_entries and reading_records.
- `approx_rows` of -1 means the table has never been analysed; it does not mean empty.
