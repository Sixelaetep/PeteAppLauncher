-- ALERTS-1 (2 Jan 2027). Phone alerts (web push to the launcher on the iPhone Home Screen).
-- pal_alerts: one sync-shaped table, record kinds by record_key: settings, sub_<id> (a device's push subscription), sent_<key> (an alert already sent, so it is never sent twice).
-- Own rows only (each person sees only their own). pal_alerts_private: the push keys and the scheduler's key; RLS on, NO policies, client roles revoked (server only, same protection as pal_google_auth).
-- Safe to re-run. Adds tables only; nothing existing changes. Undo: 047-rollback-alerts-tables.sql.
create table if not exists public.pal_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  record_key text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  unique (user_id, record_key)
);
alter table public.pal_alerts enable row level security;
drop policy if exists pal_alerts_select_own on public.pal_alerts;
drop policy if exists pal_alerts_insert_own on public.pal_alerts;
drop policy if exists pal_alerts_update_own on public.pal_alerts;
drop policy if exists pal_alerts_delete_own on public.pal_alerts;
create policy pal_alerts_select_own on public.pal_alerts for select using (auth.uid() = user_id);
create policy pal_alerts_insert_own on public.pal_alerts for insert with check (auth.uid() = user_id);
create policy pal_alerts_update_own on public.pal_alerts for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy pal_alerts_delete_own on public.pal_alerts for delete using (auth.uid() = user_id);
revoke truncate, references, trigger on public.pal_alerts from anon, authenticated;
revoke all on public.pal_alerts from anon;
drop trigger if exists pal_touch_updated_at on public.pal_alerts;
create trigger pal_touch_updated_at before insert or update on public.pal_alerts
  for each row execute function public.pal_touch_updated_at();
create index if not exists pal_alerts_user_updated_idx on public.pal_alerts (user_id, updated_at);
create index if not exists pal_alerts_record_key_idx on public.pal_alerts (record_key);

create table if not exists public.pal_alerts_private (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table public.pal_alerts_private enable row level security;
revoke all on public.pal_alerts_private from anon, authenticated;
-- the scheduler's key: made here, never shown anywhere
insert into public.pal_alerts_private (key, value) values ('cron_key', encode(extensions.gen_random_bytes(24), 'hex')) on conflict (key) do nothing;
