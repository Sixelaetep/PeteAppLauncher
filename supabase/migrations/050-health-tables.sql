-- HEALTH-1 (2 Jan 2027). Two private tables for the daily health import into Gym.
--  health_daily: one row per day (data jsonb), readable only by its owner (Gym reads it); written only by the Edge Function pal-health-ingest.
--  health_raw:   the last payloads the Shortcut sent, kept ONLY while the format is being settled; no policies, so only the Edge Function can reach it.
-- Safe to re-run. Adds tables only; nothing existing changes. Undo: 051-rollback-health-tables.sql.
create table if not exists public.health_daily (
  user_id uuid not null,
  day date not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);
alter table public.health_daily enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='health_daily' and policyname='health_daily_select_own') then
    create policy health_daily_select_own on public.health_daily for select using (auth.uid() = user_id);
  end if;
end $$;
revoke all on public.health_daily from anon;
revoke insert, update, truncate, references, trigger on public.health_daily from authenticated;

create table if not exists public.health_raw (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  received_at timestamptz not null default now(),
  body jsonb
);
alter table public.health_raw enable row level security;
revoke all on public.health_raw from anon, authenticated;
