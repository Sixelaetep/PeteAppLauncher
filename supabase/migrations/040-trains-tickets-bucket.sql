-- TRAINS-9 (1 Jan 2027). Private storage bucket for train ticket screenshots (Trains v1.08). Files live at <user id>/<ticket id>.<ext>;
-- the ticket's details are rows in pal_trains (record_key ticket_<id>). Own folder only: read and delete for the signed-in owner;
-- uploads are done by the pal-trains-ticket Edge Function (service role). Safe to re-run. Undo: 041-rollback-trains-tickets-bucket.sql.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('trains-tickets', 'trains-tickets', false, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = 8388608, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists trains_tickets_select_own on storage.objects;
drop policy if exists trains_tickets_delete_own on storage.objects;
create policy trains_tickets_select_own on storage.objects for select to authenticated
  using (bucket_id = 'trains-tickets' and (storage.foldername(name))[1] = auth.uid()::text);
create policy trains_tickets_delete_own on storage.objects for delete to authenticated
  using (bucket_id = 'trains-tickets' and (storage.foldername(name))[1] = auth.uid()::text);
