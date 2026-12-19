# Supabase notes for Pete's apps

The repo had no schema files, so this folder is the start of them. It is built from what the code uses; the exact definitions are filled in once `migrations/000-export-schema.sql` has been run and its output saved as `schema-snapshot.json`.

## How the apps use Supabase
- Shared library `pal-shared.js` (`window.PalSync`) talks to the REST API with the signed-in user's token. One table per app area, all with the same shape: `user_id`, `record_key`, `data` (jsonb), `updated_at`. Some tables are shared between users (`shared` option).
- Pull today reads the whole table (pages of 1000) every time; push is PATCH then POST if the row did not exist. Deletes are tombstones (`_deleted: true` inside `data`).
- `pal_contracts`: a small summary per app so the launcher can show current data. `pal_layout`: launcher layout, habits.
- Tables named in the code: fortnight_bundles, reading_records, pal_layout, pal_contracts, work_planner, ff_settings, ff_score_history, ff_transfer_log, ff_squad_cache, ff_manual_lineup, ff_external_check, ff_advice_cache, and gym_* (exercises, sessions, plans, programs, schedule, weight, nutrition and water tables, saved meals, circuits, trainer notes, PT sessions, fully logged days). Others (On Budget, Gigs, Claims) use their own names set in each app.
- Edge functions called: `pal-fpl-proxy` (Fantasy data), `pal-lfc-data`.
- Row-level security: own-rows only (verified for work_planner on 15 Dec 2026). Truncate, trigger and references privileges revoked for the app role.

## Rules for every thread
1. Any change to tables, policies, triggers, indexes or edge functions gets a numbered file in `migrations/` and an entry in `CHANGELOG.md` in the same release, saying which app version needs it.
2. Pete runs the SQL in the Supabase SQL editor (no connector is attached); Claude never assumes it has been run until Pete says so.
3. Every migration is safe to re-run and has a rollback.
4. Do not store keys or service-role secrets in this repo.
