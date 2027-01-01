-- Undo 040. Supabase blocks deleting storage rows by SQL: first empty the bucket (Dashboard > Storage > trains-tickets > select all > delete),
-- then run this.
drop policy if exists trains_tickets_select_own on storage.objects;
drop policy if exists trains_tickets_delete_own on storage.objects;
delete from storage.buckets where id = 'trains-tickets';
