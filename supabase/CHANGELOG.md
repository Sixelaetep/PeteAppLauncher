# Supabase changelog (append only)

| Date | Migration | What | Needed by | Status |
|---|---|---|---|---|
| 15 Dec 2026 | (earlier, not in repo) | RLS own-rows verified on work_planner; truncate/trigger/references revoked | all apps | in place |
| 19 Dec 2026 | 002-server-updated-at-and-index.sql | Server-side updated_at trigger and (user_id, updated_at) index on every sync table | changed-rows pull (pal-shared 1.15.0) | RUN by Pete 19 Dec 2026 (success returned) |
| 19 Dec 2026 | 004-larder-table.sql (rollback 005) | New shared table pal_larder (Pete + Lex, no delete policy), updated_at trigger, indexes | Larder v1.00 / launcher v12.87 | RUN by Claude through the Supabase connector 19 Dec 2026, after Pete said yes (checked: RLS on, 3 policies, trigger present); 44 recipes loaded |

Earlier history (before this file) is in `PeteAppsChangeLog.md` under the Supabase and PalSync entries.

- 19 Dec 2026: schema exported by Pete and saved as `schema-snapshot.json` (no database change).
- 19 Dec 2026: the schema snapshot was removed from the public repo and now lives in the project's shared folder (`/mnt/project-files/supabase/schema-snapshot.json`). No database change.
