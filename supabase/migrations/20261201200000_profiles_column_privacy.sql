-- Part 10 (security review, step 2 of 2): profiles column privacy.
--
-- Was 20261125400000; renumbered to the end of the sequence because it grants
-- on profiles.category, which 20261125440000 creates — a fresh database could
-- not replay it in its old slot. Running last also matches how it will reach
-- production: applied only after everything above, once staging ends.
--
-- ⚠ STAGED — DO NOT APPLY until every distributed client uses
--   get_my_profile() for own-row reads (the Part 10 build). Clients that
--   still `select('*')` from profiles get permission-denied after this.
--
-- FINDING (launch security review): profiles granted table-wide SELECT to
-- authenticated (policy: any non-blocked profile), so ANY signed-in user
-- could read ANY user's date_of_birth (exact DOB — under-18 data),
-- search_location (exact coordinates of their chosen search centre),
-- points balances, consent state and terms timestamps. UPDATE was already
-- column-restricted; SELECT was not.
--
-- FIX: SELECT is re-granted column-by-column for the public surface only.
-- Own-row full reads use get_my_profile() (20261125390000). Server-side
-- paths (definer functions, service role, fame-admin) are unaffected.

-- age_band and account_status are NOT in this list (age-rules review, 2 December 2026):
-- granting them would let any signed-in user list every under-18 and every account
-- waiting for a parent. Nothing in the app reads them for other people; own-row reads go
-- through get_my_profile().
revoke select on table public.profiles from authenticated;
grant select (
  id, handle, display_name, bio, avatar_url,
  is_private, verified, account_type,
  created_at, category
) on table public.profiles to authenticated;
