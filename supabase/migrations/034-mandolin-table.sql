-- MAN-1 (31 Dec 2026). New table for the Mandolin app (mandolin.html v1.00): one row per tune (record_key tune_<id>) and per practice session (sess_<id>),
-- the details inside `data`. Pete's own rows only (not shared).
-- Safe to re-run. Adds a table only; nothing existing changes. Undo: 035-rollback-mandolin-table.sql.
create table if not exists public.pal_mandolin (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  record_key text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  unique (user_id, record_key)
);
alter table public.pal_mandolin enable row level security;

drop policy if exists pal_mandolin_select_own on public.pal_mandolin;
drop policy if exists pal_mandolin_insert_own on public.pal_mandolin;
drop policy if exists pal_mandolin_update_own on public.pal_mandolin;
create policy pal_mandolin_select_own on public.pal_mandolin for select using (auth.uid() = user_id);
create policy pal_mandolin_insert_own on public.pal_mandolin for insert with check (auth.uid() = user_id);
create policy pal_mandolin_update_own on public.pal_mandolin for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
-- No delete policy: the app deletes with tombstones (_deleted inside data).

revoke truncate, references, trigger on public.pal_mandolin from anon, authenticated;
revoke all on public.pal_mandolin from anon;

drop trigger if exists pal_touch_updated_at on public.pal_mandolin;
create trigger pal_touch_updated_at before insert or update on public.pal_mandolin
  for each row execute function public.pal_touch_updated_at();
create index if not exists pal_mandolin_user_updated_idx on public.pal_mandolin (user_id, updated_at);
create index if not exists pal_mandolin_record_key_idx on public.pal_mandolin (record_key);
