-- PETECAL-27 (31 Dec 2026). Holds Google's long-lived refresh token per user so PeteCal reconnects to Google by itself.
-- Read and written ONLY by the Edge Function pal-gcal-token (service role). RLS is on with NO policies, and all
-- client roles are revoked, so the browser can never read the token. Safe to re-run. Undo: 033-rollback-pal-google-auth.sql.
create table if not exists public.pal_google_auth (
  user_id uuid primary key,
  refresh_token text not null,
  scope text,
  updated_at timestamptz not null default now()
);
alter table public.pal_google_auth enable row level security;
revoke all on public.pal_google_auth from anon, authenticated;
