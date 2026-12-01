-- Phase 2 security tests: the anonymous surface is exactly the intended one.
-- Anonymous visitors may call only the deliberate public functions; every
-- table is behind RLS and none of the private ones is readable at all.
--
-- The allowlist below is EXACT ON PURPOSE: adding a new anon-callable function
-- fails this test until the list is updated in the same change — a deliberate
-- speed bump on widening the anonymous surface.

begin;

create extension if not exists pgtap with schema extensions;

select plan(14);

-- ---------------------------------------------------------------------------
-- Structural guarantees (checked as postgres).
-- ---------------------------------------------------------------------------
select is(
  (select string_agg(p.proname::text, ', ' order by p.proname::text collate "C")
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and has_function_privilege('anon', p.oid, 'execute')),
  'check_two_step, country_check, get_public_post, get_public_profile, '
  || 'get_public_profile_posts, is_handle_available, join_waitlist, '
  || 'resolve_handle, submit_anon_feedback, two_step_ok',
  'Anon can execute exactly the ten intended public functions');

select is_empty(
  $$ select t.tablename::text
     from pg_tables t
     join pg_class c on c.relname = t.tablename
       and c.relnamespace = 'public'::regnamespace
     where t.schemaname = 'public' and not c.relrowsecurity $$,
  'Every table in public has row level security enabled');

-- ---------------------------------------------------------------------------
-- Fixtures: a public account with a public post, and a private account.
-- ---------------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'a1111111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'anon-test-carol@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b2222222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'anon-test-priya@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}');

insert into public.profiles (id, handle, display_name, date_of_birth, is_private) values
  ('a1111111-1111-1111-1111-111111111111', 'anon_carol', 'Anon Carol', '1990-01-01', false),
  ('b2222222-2222-2222-2222-222222222222', 'anon_priya', 'Anon Priya', '1990-01-01', true);

insert into public.posts (id, user_id, media_url, thumbnail_url, media_type,
                          caption, visibility, moderation_status)
values ('d1000000-0000-0000-0000-000000000001', 'a1111111-1111-1111-1111-111111111111',
        'https://cdn.test/c.jpg', 'https://cdn.test/c_t.jpg', 'image',
        'hello world', 'public', 'approved');

-- True when the current role sees no data there: zero rows, or no permission
-- at all (which of the two depends on the environment's default table grants).
create function pg_temp.reads_nothing(_sql text) returns boolean
language plpgsql as $helper$
declare _n bigint;
begin
  execute 'select count(*) from (' || _sql || ') q' into _n;
  return _n = 0;
exception when insufficient_privilege then
  return true;
end $helper$;
grant execute on function pg_temp.reads_nothing(text) to authenticated, anon;

-- ---------------------------------------------------------------------------
-- As anon: direct table access yields nothing.
-- ---------------------------------------------------------------------------
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

-- "Gives nothing" is zero rows or permission denied, whichever this
-- environment's default table grants produce; both deny the data.
select ok((select count(*) = 0 from public.profiles),
  'Anon sees zero profiles through RLS');
select ok(pg_temp.reads_nothing('select 1 from public.posts where visibility <> ''public'''),
  'The posts table gives anon no non-public post');
select ok(pg_temp.reads_nothing('select 1 from public.messages'),
  'The messages table gives anon nothing');
select ok(pg_temp.reads_nothing('select 1 from public.swipes'),
  'The swipes table gives anon nothing');
select ok(pg_temp.reads_nothing('select 1 from public.points_ledger'),
  'The points ledger gives anon nothing');
select ok(pg_temp.reads_nothing('select 1 from public.backup_codes'),
  'The backup codes table gives anon nothing');
select throws_ok($$ select 1 from public.get_deck(10, '{}') $$, '42501', null,
  'Anon cannot call the deck');

-- ---------------------------------------------------------------------------
-- As anon: the deliberate public functions work, within their own limits.
-- ---------------------------------------------------------------------------
select isnt_empty($$ select 1 from public.get_public_profile('anon_carol') $$,
  'Anon can view a public profile (control)');
select is_empty($$ select 1 from public.get_public_profile('anon_priya') $$,
  'A private account has no public profile page');
select isnt_empty($$ select 1 from public.get_public_post('d1000000-0000-0000-0000-000000000001') $$,
  'Anon can view a public post by link (control)');
select is_empty($$ select 1 from public.get_public_profile_posts('anon_priya', 50) $$,
  'A private account''s posts have no public listing');
select lives_ok($$ select public.is_handle_available('some_free_handle') $$,
  'Anon can check handle availability during signup (control)');

select * from finish();

rollback;
