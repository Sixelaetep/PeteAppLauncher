-- PETECAL-4 (28 Dec 2026). New table for PeteCal's Trips section (petecal.html v1.03): one row per trip, record_key trip_<id>,
-- the trip's details and items (itinerary, bookings, packing, notes) inside `data`. Pete's own rows only (not shared).
-- Safe to re-run. Adds a table only; nothing existing changes. Undo: 031-rollback-petecal-trips-table.sql.
create table if not exists public.pal_trips (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  record_key text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  unique (user_id, record_key)
);
alter table public.pal_trips enable row level security;

drop policy if exists pal_trips_select_own on public.pal_trips;
drop policy if exists pal_trips_insert_own on public.pal_trips;
drop policy if exists pal_trips_update_own on public.pal_trips;
create policy pal_trips_select_own on public.pal_trips for select using (auth.uid() = user_id);
create policy pal_trips_insert_own on public.pal_trips for insert with check (auth.uid() = user_id);
create policy pal_trips_update_own on public.pal_trips for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
-- No delete policy: the app deletes with tombstones (_deleted inside data).

revoke truncate, references, trigger on public.pal_trips from anon, authenticated;
revoke all on public.pal_trips from anon;

drop trigger if exists pal_touch_updated_at on public.pal_trips;
create trigger pal_touch_updated_at before insert or update on public.pal_trips
  for each row execute function public.pal_touch_updated_at();
create index if not exists pal_trips_user_updated_idx on public.pal_trips (user_id, updated_at);
create index if not exists pal_trips_record_key_idx on public.pal_trips (record_key);
