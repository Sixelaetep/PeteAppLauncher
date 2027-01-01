-- TRAINS-1 (1 Jan 2027). New table for the Trains app (trains.html v1.00): saved places (place_<id>), the pinned train (pin_cur) and settings (cfg_main),
-- the details inside `data`. Pete's own rows only (not shared).
-- Safe to re-run. Adds a table only; nothing existing changes. Undo: 039-rollback-trains-table.sql.
create table if not exists public.pal_trains (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  record_key text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  unique (user_id, record_key)
);
alter table public.pal_trains enable row level security;

drop policy if exists pal_trains_select_own on public.pal_trains;
drop policy if exists pal_trains_insert_own on public.pal_trains;
drop policy if exists pal_trains_update_own on public.pal_trains;
create policy pal_trains_select_own on public.pal_trains for select using (auth.uid() = user_id);
create policy pal_trains_insert_own on public.pal_trains for insert with check (auth.uid() = user_id);
create policy pal_trains_update_own on public.pal_trains for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
-- No delete policy: the app deletes with tombstones (_deleted inside data).

revoke truncate, references, trigger on public.pal_trains from anon, authenticated;
revoke all on public.pal_trains from anon;

drop trigger if exists pal_touch_updated_at on public.pal_trains;
create trigger pal_touch_updated_at before insert or update on public.pal_trains
  for each row execute function public.pal_touch_updated_at();
create index if not exists pal_trains_user_updated_idx on public.pal_trains (user_id, updated_at);
create index if not exists pal_trains_record_key_idx on public.pal_trains (record_key);
