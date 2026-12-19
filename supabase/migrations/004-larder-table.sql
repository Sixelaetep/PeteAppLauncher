-- LARDER-001 (19 Dec 2026). New table for the Larder app (larder.html): household stock, emergency boxes, recipes,
-- week and day plans, shopping list, cooking log and settings. One sync-shaped table, record kinds told apart by
-- record_key prefix (item_, recipe_, plan_, shop_, cook_, __settings__), shared between Pete and Lex like pal_film_tracker.
-- Safe to re-run. Adds a table only; nothing existing changes. Undo: 005-rollback-larder-table.sql.
create table if not exists public.pal_larder (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  record_key text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  unique (user_id, record_key)
);
alter table public.pal_larder enable row level security;

drop policy if exists pal_larder_select_shared on public.pal_larder;
drop policy if exists pal_larder_insert_shared on public.pal_larder;
drop policy if exists pal_larder_update_shared on public.pal_larder;
create policy pal_larder_select_shared on public.pal_larder for select
  using (auth.uid() = any (array['d3203136-833d-405b-9a48-13d7045df4fd'::uuid, '0e5607ff-7bc8-420e-92c6-fa82b680a0f0'::uuid]));
create policy pal_larder_insert_shared on public.pal_larder for insert
  with check (auth.uid() = any (array['d3203136-833d-405b-9a48-13d7045df4fd'::uuid, '0e5607ff-7bc8-420e-92c6-fa82b680a0f0'::uuid]) and auth.uid() = user_id);
create policy pal_larder_update_shared on public.pal_larder for update
  using (auth.uid() = any (array['d3203136-833d-405b-9a48-13d7045df4fd'::uuid, '0e5607ff-7bc8-420e-92c6-fa82b680a0f0'::uuid]))
  with check (auth.uid() = any (array['d3203136-833d-405b-9a48-13d7045df4fd'::uuid, '0e5607ff-7bc8-420e-92c6-fa82b680a0f0'::uuid]));
-- No delete policy: the apps delete with tombstones (_deleted inside data).

revoke truncate, references, trigger on public.pal_larder from anon, authenticated;
revoke all on public.pal_larder from anon;

drop trigger if exists pal_touch_updated_at on public.pal_larder;
create trigger pal_touch_updated_at before insert or update on public.pal_larder
  for each row execute function public.pal_touch_updated_at();
create index if not exists pal_larder_user_updated_idx on public.pal_larder (user_id, updated_at);
create index if not exists pal_larder_record_key_idx on public.pal_larder (record_key);
