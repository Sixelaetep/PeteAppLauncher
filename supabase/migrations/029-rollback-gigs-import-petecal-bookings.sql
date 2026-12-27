-- Undo 028: removes only the imported rows (PeteCal's events rows were never touched).
delete from public.pal_music where record_key like 'mygig\_mg\_%' escape '\' and data->>'src' = 'petecal';
