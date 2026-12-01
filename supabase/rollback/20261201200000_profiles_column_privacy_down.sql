-- Rollback for 20261201200000_profiles_column_privacy (was 20261125400000).
-- Restores the pre-Part-10 table-wide SELECT (the leak!) only because a
-- rollback must restore the old app's behaviour; re-apply the migration as
-- soon as the old client is retired.
grant select on table public.profiles to authenticated;
