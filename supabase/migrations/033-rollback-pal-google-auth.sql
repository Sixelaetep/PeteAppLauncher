-- Undo 032. Drops the stored Google refresh tokens (PeteCal then needs a Reconnect tap hourly again).
drop table if exists public.pal_google_auth;
