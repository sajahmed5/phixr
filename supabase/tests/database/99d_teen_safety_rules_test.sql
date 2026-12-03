-- Under-18 safety rules (20261202110000_teen_safety_rules, Ofcom ICU F1): no people
-- suggestions to or of under-18s, adults can't follow them (the teen invites instead),
-- adults see a teen as private, share links never show a teen, teens are only put in chats
-- by friends, and teens' posts carry no area. Every "can't" has a positive control.

begin;

create extension if not exists pgtap with schema extensions;

select plan(41);

-- Ada and Ben: adults. Tia: 16, public. Kit and Lou: 14.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('f9d00000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'tsr-' || n || '@test.local', 'x', now(), now(), now(),
       '{"provider":"email"}', '{}'
  from unnest(array['01','02','11','12','13']) as n;

insert into public.profiles (id, handle, display_name, date_of_birth, bio) values
  ('f9d00000-0000-0000-0000-000000000001', 'tsr_ada', 'Ada', '1990-01-01', 'adult'),
  ('f9d00000-0000-0000-0000-000000000002', 'tsr_ben', 'Ben', '1990-01-01', 'adult'),
  ('f9d00000-0000-0000-0000-000000000011', 'tsr_tia', 'Tia', (now() - interval '16 years 2 months')::date, 'my school'),
  ('f9d00000-0000-0000-0000-000000000012', 'tsr_kit', 'Kit', (now() - interval '14 years 2 months')::date, ''),
  ('f9d00000-0000-0000-0000-000000000013', 'tsr_lou', 'Lou', (now() - interval '14 years 2 months')::date, '');
-- Tia has chosen public (teens start private).
update public.profiles set is_private = false, require_follow_approval = false
 where id = 'f9d00000-0000-0000-0000-000000000011';
-- Everyone here lives in the UK, where these rules are switched on
-- (20261202130000_country_teen_rules). Set after sign-up: Kit and Lou are under the UK's
-- joining age, as accounts made before it changed would be.
update public.profiles set country = 'GB' where handle like 'tsr\_%';
-- Ari: 14, in Thailand, where none of the extra switches are on.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
values ('00000000-0000-0000-0000-000000000000', 'f9d00000-0000-0000-0000-000000000021',
        'authenticated', 'authenticated', 'tsr-21@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}');
insert into public.profiles (id, handle, display_name, date_of_birth, country)
values ('f9d00000-0000-0000-0000-000000000021', 'tsr_ari', 'Ari', (now() - interval '14 years 2 months')::date, 'TH');

-- One shared interest, and a public post each from Ben and Tia, so suggestions have
-- someone to offer.
insert into public.tags (id, name) values ('f9daaaaa-0000-0000-0000-000000000001', 'tsr-interest');
insert into public.user_tags (user_id, tag_id)
select ('f9d00000-0000-0000-0000-0000000000' || n)::uuid, 'f9daaaaa-0000-0000-0000-000000000001'
  from unnest(array['01','12']) as n;

create function pg_temp.post(_id text, _user text, _label text default null) returns void language sql as $$
  insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility,
                            moderation_status, location_label, location_cell)
  values (('f9dd0000-0000-0000-0000-0000000000' || _id)::uuid,
          ('f9d00000-0000-0000-0000-0000000000' || _user)::uuid,
          'https://cdn.test/p.jpg', 'https://cdn.test/p_t.jpg', 'image', '', 'public', 'approved',
          _label, case when _label is null then null else 'tsrcell' end);
$$;
select pg_temp.post('02', '02', 'Manchester');
select pg_temp.post('11', '11', 'Manchester');
insert into public.post_tags (post_id, tag_id, source)
select ('f9dd0000-0000-0000-0000-0000000000' || n)::uuid, 'f9daaaaa-0000-0000-0000-000000000001', 'user'
  from unnest(array['02','11']) as n;

create function pg_temp.as_user(_n text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', 'f9d00000-0000-0000-0000-0000000000' || _n, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.uid(_n text) returns uuid language sql as $$
  select ('f9d00000-0000-0000-0000-0000000000' || _n)::uuid;
$$;
grant execute on function pg_temp.as_user(text), pg_temp.uid(text) to authenticated;
-- Read posts and follows through the real row rules (granted here so the test doesn't depend on
-- the local stack's table grants).
grant select on public.posts to authenticated;
grant select, insert on public.follows to authenticated;
create function pg_temp.sees_post(_id text) returns boolean language sql as $$
  select exists (select 1 from public.posts where id = ('f9dd0000-0000-0000-0000-0000000000' || _id)::uuid);
$$;
grant execute on function pg_temp.sees_post(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Location (checked first, before anyone reads the posts). Since 20261203120000 UK teens
-- may tag a place too (the switch is off); 99l checks the switch itself still works.
select is((select location_label from public.posts where id = 'f9dd0000-0000-0000-0000-000000000011'), 'Manchester',
  'A UK under-18''s post keeps the place they chose');
select is((select location_label from public.posts where id = 'f9dd0000-0000-0000-0000-000000000002'), 'Manchester',
  'Control: an adult''s post keeps its area');

-- ---------------------------------------------------------------------------
-- 1. Suggestions
select pg_temp.as_user('01');
set local role authenticated;
select ok(not exists (select 1 from public.people_to_follow(50) t where t.handle = 'tsr_tia'),
  'An under-18 is never suggested to an adult');
select ok(exists (select 1 from public.people_to_follow(50) t where t.handle = 'tsr_ben'),
  'Control: an adult is suggested to an adult');
reset role;

select pg_temp.as_user('12');
set local role authenticated;
select is((select count(*)::int from public.people_to_follow(50)), 0, 'An under-18 is shown no "People you might like"');
select is((select count(*)::int from public.get_suggested_accounts(50)), 0, 'An under-18 is shown no sign-up suggestions');
select is((select count(*)::int from public.recommended_accounts(50)), 0, 'An under-18 is shown no Find people suggestions');
reset role;

-- ---------------------------------------------------------------------------
-- 2. Follows
select pg_temp.as_user('02');
set local role authenticated;
select throws_like($$ insert into public.follows (follower_id, followee_id, status)
                      values (pg_temp.uid('02'), pg_temp.uid('11'), 'pending') $$,
  '%adults can''t follow under-18s%', 'An adult can''t request to follow an under-18');
select lives_ok($$ insert into public.follows (follower_id, followee_id, status)
                   values (pg_temp.uid('02'), pg_temp.uid('01'), 'pending') $$,
  'Control: an adult can follow an adult');
reset role;

select pg_temp.as_user('11');
set local role authenticated;
select throws_like($$ select public.invite_to_follow(pg_temp.uid('12')) $$, '%send a follow request instead%',
  'An invite only goes to an adult');
select ok((select can_invite from public.get_profile_overview('tsr_ada')), 'An under-18 is offered "Invite to follow you" on an adult''s profile');
select ok(not (select can_invite from public.get_profile_overview('tsr_kit')), '...but not on another under-18''s');
select is(public.invite_to_follow(pg_temp.uid('01')), 'sent', 'An under-18 can invite an adult to follow them');
select ok((select invite_pending from public.get_profile_overview('tsr_ada')), '...and sees the invite as waiting');
reset role;
select ok(exists (select 1 from public.notifications where user_id = pg_temp.uid('01')
                    and type = 'follow_invite' and actor_id = pg_temp.uid('11')),
  '...and the adult gets an alert');

select pg_temp.as_user('01');
set local role authenticated;
select ok(public.respond_to_follow_invite(pg_temp.uid('11'), true), 'The adult accepts the invite');
reset role;
select is((select status from public.follows where follower_id = pg_temp.uid('01') and followee_id = pg_temp.uid('11')),
  'accepted', '...and now follows the under-18');
select ok(not exists (select 1 from public.follow_invites where inviter_id = pg_temp.uid('11')),
  '...and the invite is gone');

select pg_temp.as_user('12');
set local role authenticated;
select lives_ok($$ insert into public.follows (follower_id, followee_id, status)
                   values (pg_temp.uid('12'), pg_temp.uid('13'), 'pending') $$,
  'An under-18 can still request to follow another under-18');
reset role;

-- ---------------------------------------------------------------------------
-- 3. What an adult sees
select pg_temp.as_user('02');
set local role authenticated;
select ok((select shielded and locked and bio is null and follower_count is null and post_count is null
             from public.get_profile_overview('tsr_tia')),
  'An adult who doesn''t follow her sees only name and photo of a public under-18');
select ok(not pg_temp.sees_post('11'), '...and can''t read her public post');
select ok(not public.can_see_stories(pg_temp.uid('02'), pg_temp.uid('11')), '...or her stories');
reset role;

select pg_temp.as_user('01');
set local role authenticated;
select ok((select not shielded and bio = 'my school' from public.get_profile_overview('tsr_tia')),
  'Control: the adult she accepted sees her profile');
select ok(pg_temp.sees_post('11'), '...and her post');
reset role;

select pg_temp.as_user('13');
set local role authenticated;
select ok(pg_temp.sees_post('11'), 'Control: another under-18 can read her public post');
reset role;

-- ---------------------------------------------------------------------------
-- 4. Share links
set local role anon;
select is_empty($$ select 1 from public.get_public_post('f9dd0000-0000-0000-0000-000000000011') $$,
  'A share link never shows an under-18''s post');
select is_empty($$ select 1 from public.get_public_profile('tsr_tia') $$,
  'A share link never shows an under-18''s profile');
select isnt_empty($$ select 1 from public.get_public_post('f9dd0000-0000-0000-0000-000000000002') $$,
  'Control: a share link shows an adult''s public post');
reset role;

-- ---------------------------------------------------------------------------
-- 5. Messages
select pg_temp.as_user('12');
set local role authenticated;
select throws_like($$ select public.start_direct(pg_temp.uid('13')) $$, '%once you follow each other%',
  'An under-18 can''t message an under-18 they aren''t friends with');
reset role;
update public.follows set status = 'accepted'
 where follower_id = pg_temp.uid('12') and followee_id = pg_temp.uid('13');
insert into public.follows (follower_id, followee_id, status) values (pg_temp.uid('13'), pg_temp.uid('12'), 'accepted');
select pg_temp.as_user('12');
set local role authenticated;
select lives_ok($$ select public.start_direct(pg_temp.uid('13')) $$,
  'Once they follow each other, they can message');
reset role;
select pg_temp.as_user('01');
set local role authenticated;
select lives_ok($$ select public.start_direct(pg_temp.uid('02')) $$,
  'Control: adults can still message adults');
reset role;

-- ---------------------------------------------------------------------------
-- Follower lists: nobody can read anyone else's.
select pg_temp.as_user('02');
set local role authenticated;
select is((select count(*)::int from public.follows where followee_id = pg_temp.uid('11')), 0,
  'An adult can''t list an under-18''s followers');
reset role;

-- ---------------------------------------------------------------------------
-- Elsewhere: a 14-year-old in Thailand gets the Phixr standard, not the UK's extras.
select pg_temp.as_user('21');
set local role authenticated;
select is(public.my_teen_rules() ->> 'no_suggestions', 'false', 'In Thailand a teen isn''t cut off from suggestions');
select is(public.my_teen_rules() ->> 'dm_friends_only', 'false', '...or limited to friends-only chats');
select lives_ok($$ update public.profiles set is_private = false where id = auth.uid() $$,
  '...and can go public without a parent');
reset role;
select pg_temp.as_user('11');
set local role authenticated;
select is(public.my_teen_rules() ->> 'no_suggestions', 'true', 'Control: in the UK the switches are on');
reset role;
select pg_temp.post('21', '21', 'Bangkok');
select is((select location_label from public.posts where id = 'f9dd0000-0000-0000-0000-000000000021'), 'Bangkok',
  'In Thailand a teen''s post keeps its area');
select pg_temp.as_user('02');
set local role authenticated;
select lives_ok($$ insert into public.follows (follower_id, followee_id, status)
                   values (pg_temp.uid('02'), pg_temp.uid('21'), 'pending') $$,
  'In Thailand an adult can ask to follow a teen (the teen still approves)');
select ok(not (select shielded from public.get_profile_overview('tsr_ari')),
  '...and sees a public teen''s profile as public');
reset role;
select ok(exists (select 1 from public.notifications n where n.user_id = pg_temp.uid('21') and n.type = 'follow_request')
          or exists (select 1 from public.follows f where f.follower_id = pg_temp.uid('02') and f.followee_id = pg_temp.uid('21')),
  '...as a request she can answer');
set local role anon;
select isnt_empty($$ select 1 from public.get_public_profile('tsr_ari') $$,
  '...and a share link shows her public profile, as on Instagram');
reset role;

select * from finish();
rollback;
