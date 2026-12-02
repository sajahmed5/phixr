-- Rollback for 20261202050000_email_later.
-- Removes the "confirm your email first" rules and the 5-a-day address fixes.
-- Switch Supabase's "Allow unverified email sign in" OFF before running this, or new
-- unconfirmed accounts could post, comment and message with nothing stopping them.
-- The app still shows its confirm-email messages; the server just stops enforcing them.

drop policy if exists objects_confirm_email on storage.objects;

drop trigger if exists a_confirm_email on public.posts;
drop trigger if exists a_confirm_email on public.stories;
drop trigger if exists a_confirm_email on public.comments;
drop trigger if exists a_confirm_email on public.messages;
drop trigger if exists a_confirm_email on public.boosts;
drop trigger if exists a_confirm_email on public.business_places;
drop trigger if exists a_confirm_email on public.business_venues;
drop trigger if exists a_confirm_email on public.business_applications;
drop trigger if exists a_confirm_email on public.tick_requests;
drop trigger if exists a_confirm_email on public.post_drafts;
drop trigger if exists a_confirm_email_new on public.profiles;
drop trigger if exists a_confirm_email on public.profiles;

drop function if exists public.claim_email_fix();
drop table if exists public.email_fixes;
drop function if exists public.tg_confirm_email();
drop function if exists public.my_email_confirmed();
drop function if exists public.email_confirmed(uuid);
