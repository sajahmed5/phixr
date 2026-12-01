-- Phase 2 security tests: one user's private data is invisible to another.
-- Covers: DMs, swipes, drafts, backup codes, points ledger (launch plan Phase 2).
-- Fixtures are created as postgres and rolled back at the end.

begin;

create extension if not exists pgtap with schema extensions;

select plan(15);

-- ---------------------------------------------------------------------------
-- Fixtures (as postgres; RLS does not apply to the superuser).
-- ---------------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'a1111111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'sec-test-alice@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b2222222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'sec-test-bob@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}');

insert into public.profiles (id, handle, display_name, date_of_birth) values
  ('a1111111-1111-1111-1111-111111111111', 'sec_alice', 'Sec Alice', '1990-01-01'),
  ('b2222222-2222-2222-2222-222222222222', 'sec_bob',   'Sec Bob',   '1990-01-01');

-- A DM conversation that only Alice belongs to, with one message.
insert into public.conversations (id, type, created_by)
values ('c0000000-0000-0000-0000-00000000000c', 'direct',
        'a1111111-1111-1111-1111-111111111111');
insert into public.conversation_members (conversation_id, user_id)
values ('c0000000-0000-0000-0000-00000000000c', 'a1111111-1111-1111-1111-111111111111');
insert into public.messages (conversation_id, sender_id, body_enc)
values ('c0000000-0000-0000-0000-00000000000c', 'a1111111-1111-1111-1111-111111111111',
        public._enc('top secret dm'));

-- Bob has a public post; Alice swiped right on it (swipe anonymity!).
insert into public.posts (id, user_id, media_url, thumbnail_url, media_type,
                          caption, visibility, moderation_status)
values ('d0000000-0000-0000-0000-00000000000d', 'b2222222-2222-2222-2222-222222222222',
        'https://cdn.test/p.jpg', 'https://cdn.test/p_t.jpg', 'image',
        'a post to swipe on', 'public', 'approved');
insert into public.swipes (user_id, post_id, direction)
values ('a1111111-1111-1111-1111-111111111111', 'd0000000-0000-0000-0000-00000000000d', 'right');

-- Alice's draft, backup code and points.
insert into public.post_drafts (user_id, payload)
values ('a1111111-1111-1111-1111-111111111111', '{"caption":"unfinished"}');
insert into public.backup_codes (user_id, code_hash)
values ('a1111111-1111-1111-1111-111111111111', 'deadbeefdeadbeef');
insert into public.points_ledger (user_id, delta, reason)
values ('a1111111-1111-1111-1111-111111111111', 50, 'seed_activity');

-- True when the current role sees no data there: zero rows, or no permission
-- at all. Both deny the data; which one you get depends on the environment's
-- default table grants.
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
-- As Bob: none of Alice's private data is reachable.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"b2222222-2222-2222-2222-222222222222","role":"authenticated"}', true);

-- Raw tables give Bob nothing. Depending on the environment's default grants
-- (hosted projects have broader table grants than a fresh local stack), that is
-- either permission denied or zero rows — both mean "no data", which is the
-- security property. pg_temp.reads_nothing captures exactly that.
select ok(pg_temp.reads_nothing('select 1 from public.messages'),
  'The messages table gives Bob nothing');
select ok(pg_temp.reads_nothing('select 1 from public.swipes'),
  'The swipes table gives Bob nothing');
select ok(pg_temp.reads_nothing('select 1 from public.points_ledger'),
  'The points ledger gives Bob nothing');
select ok(pg_temp.reads_nothing('select 1 from public.backup_codes'),
  'The backup codes table gives Bob nothing');

-- And the read functions give Bob none of Alice's data.
select is_empty($$ select 1 from public.get_messages('c0000000-0000-0000-0000-00000000000c', 30, null) $$,
  'Bob cannot read Alice''s DMs through get_messages');
select is_empty($$ select 1 from public.get_conversations() $$,
  'Alice''s conversation is not in Bob''s inbox');
select is_empty($$ select 1 from public.get_my_swipes('right', 50, null) $$,
  'Alice''s swipe is not in Bob''s swipe history (swipe anonymity)');
select is_empty($$ select 1 from public.get_points_history(null, 50) $$,
  'Alice''s points are not in Bob''s history');
select is_empty($$ select 1 from public.post_drafts $$,
  'Bob cannot read Alice''s drafts');
select throws_ok($$ insert into public.post_drafts (user_id, payload)
                    values ('a1111111-1111-1111-1111-111111111111', '{}') $$, '42501', null,
  'Bob cannot create a draft under Alice''s name');

-- ---------------------------------------------------------------------------
-- As Alice: she can read her own data (the tests above are not vacuous).
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"a1111111-1111-1111-1111-111111111111","role":"authenticated"}', true);

select isnt_empty($$ select 1 from public.get_messages('c0000000-0000-0000-0000-00000000000c', 30, null) $$,
  'Alice can read her own DMs');
select isnt_empty($$ select 1 from public.get_my_swipes('right', 50, null) $$,
  'Alice can read her own swipes');
select isnt_empty($$ select 1 from public.post_drafts $$,
  'Alice can read her own drafts');
select isnt_empty($$ select 1 from public.get_points_history(null, 50) $$,
  'Alice can read her own points history');
select ok(pg_temp.reads_nothing('select 1 from public.backup_codes'),
  'Even the owner gets nothing from the backup codes table');

select * from finish();

rollback;
