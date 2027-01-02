-- 044: drops data nothing uses. Backups (JSON) were saved in the project shared folder on 2 Jan 2027:
--   supabase/backups/retired_20261105-2027-01-02.json and supabase/backups/pt-tables-2027-01-02.json
-- No CASCADE on purpose: if anything still depends on these, the statement fails and nothing is dropped.
drop table if exists public.pt_appointments, public.pt_sessions, public.pt_measurements,
  public.pt_programs, public.pt_exercises, public.pt_tags, public.pt_clients;
drop table if exists retired_20261105.fs_records, retired_20261105.meal_categories, retired_20261105.meal_ingredients, retired_20261105.meal_plans,
  retired_20261105.meal_recipes, retired_20261105.meal_settings, retired_20261105.meal_shopping, retired_20261105.pal_diagnostics, retired_20261105.ti_records;
drop schema if exists retired_20261105 restrict;
