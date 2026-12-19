# Supabase notes for Pete's apps

The live schema export (tables, columns, policies, indexes, function names) is NOT in this public repo. It lives in the project's shared folder at `/mnt/project-files/supabase/schema-snapshot.json` (Pete's decision, 19 Dec 2026). It was produced by `migrations/000-export-schema.sql`; re-run that after any database change and replace the file there. Threads read the schema from that file.

## How the apps use Supabase
- Shared library `pal-shared.js` (`window.PalSync`) talks to the REST API with the signed-in user's token. One table per app area, all with the same shape: `user_id`, `record_key`, `data` (jsonb), `updated_at`. Some tables are shared between users (`shared` option).
- Pull today reads the whole table (pages of 1000) every time; push is PATCH then POST if the row did not exist. Deletes are tombstones (`_deleted: true` inside `data`).
- `pal_contracts`: a small summary per app so the launcher can show current data. `pal_layout`: launcher layout, habits.
- Tables (from the snapshot, taken 19 Dec 2026): 64 in `public`, RLS on for all. 33 use the sync shape (`user_id`, `record_key`, `data`, `updated_at`); the full list is in the snapshot, not here. The biggest by rows are the film tracker, music, On Budget and Reading tables.
- Not sync-shaped: Gigs & Trips events, the HTML vault, the personal-trainer tables, the Liverpool data warehouse (filled by server functions; RLS on with no policies, so only server roles can read it), music refresh state and cache, and the Fantasy API cache.
- Edge functions called: `pal-fpl-proxy` (Fantasy data), `pal-lfc-data`.
- Row-level security: all 82 policies are scoped by `auth.uid()` (checked 19 Dec 2026); no open policies. The personal-trainer tables are scoped by `trainer_id`. Truncate, trigger and references privileges revoked for the app role.

## Rules for every thread
1. Any change to tables, policies, triggers, indexes or edge functions gets a numbered file in `migrations/` and an entry in `CHANGELOG.md` in the same release, saying which app version needs it.
2. Pete runs the SQL in the Supabase SQL editor, or (since 19 Dec 2026, Supabase connector attached) Claude applies a migration through the connector only after Pete says yes to that migration. Claude never assumes it has been run until it has been run and checked.
3. Every migration is safe to re-run and has a rollback.
4. Do not store keys or service-role secrets in this repo.

## Findings from the 19 Dec 2026 export
- No triggers exist on any table. A function `update_updated_at()` exists but nothing uses it; migration 002 adds its own `pal_touch_updated_at()` instead.
- Only two tables had an `updated_at` index before 002 (the music and Horizon tables). 002 added the rest.
- `approx_rows` of -1 means the table has never been analysed; it does not mean empty.
