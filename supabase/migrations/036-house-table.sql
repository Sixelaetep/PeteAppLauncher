-- HOUSE-1 (1 Jan 2027). New table for the House app (house.html): places (floor > room > any depth of places) and the things kept in them.
-- One sync-shaped table, record kinds told apart by record_key prefix: node_<id> (floor, room or place, with its parent) and item_<id>.
-- Shared between Pete and Lex like pal_larder. Safe to re-run. Adds a table only; nothing existing changes. Undo: 037-rollback-house-table.sql.
create table if not exists public.pal_house (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  record_key text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  unique (user_id, record_key)
);
alter table public.pal_house enable row level security;

drop policy if exists pal_house_select_shared on public.pal_house;
drop policy if exists pal_house_insert_shared on public.pal_house;
drop policy if exists pal_house_update_shared on public.pal_house;
create policy pal_house_select_shared on public.pal_house for select
  using (auth.uid() = any (array['d3203136-833d-405b-9a48-13d7045df4fd'::uuid, '0e5607ff-7bc8-420e-92c6-fa82b680a0f0'::uuid]));
create policy pal_house_insert_shared on public.pal_house for insert
  with check (auth.uid() = any (array['d3203136-833d-405b-9a48-13d7045df4fd'::uuid, '0e5607ff-7bc8-420e-92c6-fa82b680a0f0'::uuid]) and auth.uid() = user_id);
create policy pal_house_update_shared on public.pal_house for update
  using (auth.uid() = any (array['d3203136-833d-405b-9a48-13d7045df4fd'::uuid, '0e5607ff-7bc8-420e-92c6-fa82b680a0f0'::uuid]))
  with check (auth.uid() = any (array['d3203136-833d-405b-9a48-13d7045df4fd'::uuid, '0e5607ff-7bc8-420e-92c6-fa82b680a0f0'::uuid]));
-- No delete policy: the app deletes with tombstones (_deleted inside data).

revoke truncate, references, trigger on public.pal_house from anon, authenticated;
revoke all on public.pal_house from anon;

drop trigger if exists pal_touch_updated_at on public.pal_house;
create trigger pal_touch_updated_at before insert or update on public.pal_house
  for each row execute function public.pal_touch_updated_at();
create index if not exists pal_house_user_updated_idx on public.pal_house (user_id, updated_at);
create index if not exists pal_house_record_key_idx on public.pal_house (record_key);
