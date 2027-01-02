-- 042 (TRAINS-15, 2 Jan 2027): train tickets are removed from the Trains app.
-- Deletes the ticket rows in pal_trains and the two storage policies. Re-runnable.
-- The files in the bucket and the bucket itself are removed separately (Supabase blocks deleting storage rows with SQL).
delete from public.pal_trains where record_key like 'ticket\_%';
drop policy if exists trains_tickets_select_own on storage.objects;
drop policy if exists trains_tickets_delete_own on storage.objects;
