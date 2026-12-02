-- Age-rules review fixes (20261202160000_age_rules_fixes). Each gap the review found is
-- now closed, and each has a control showing the normal case still works.

begin;

create extension if not exists pgtap with schema extensions;

select plan(20);

grant select, insert, update on public.follows, public.posts, public.comments, public.swipes, public.profiles
  to authenticated;  -- the local stack lacks these grants

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('e9f00000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'arf-' || n || '@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}'
  from unnest(array['01','02','03','04','05']) n;
-- Teen (16, UK, public). Adult and Adult2 (UK). Wait (15, Florida, waiting). Thai teen (16).
insert into public.profiles (id, handle, display_name, date_of_birth, country) values
  ('e9f00000-0000-0000-0000-000000000001', 'arf_teen', 'Teen', (now() - interval '16 years 2 months')::date, 'GB'),
  ('e9f00000-0000-0000-0000-000000000002', 'arf_adult', 'Adult', '1990-01-01', 'GB'),
  ('e9f00000-0000-0000-0000-000000000004', 'arf_adult2', 'Adult Two', '1990-01-01', 'GB'),
  ('e9f00000-0000-0000-0000-000000000005', 'arf_thai', 'Thai', (now() - interval '16 years 2 months')::date, 'TH');
insert into public.profiles (id, handle, display_name, date_of_birth, country, us_state) values
  ('e9f00000-0000-0000-0000-000000000003', 'arf_wait', 'Wait', (now() - interval '15 years 2 months')::date, 'US', 'FL');
update public.profiles set is_private = false where handle in ('arf_teen', 'arf_thai');
insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status) values
  ('e9fd0000-0000-0000-0000-000000000001', 'e9f00000-0000-0000-0000-000000000001', 'https://c/p.jpg', 'https://c/t.jpg', 'image', 'teen', 'public', 'approved'),
  ('e9fd0000-0000-0000-0000-000000000002', 'e9f00000-0000-0000-0000-000000000002', 'https://c/p.jpg', 'https://c/t.jpg', 'image', 'adult', 'public', 'approved'),
  ('e9fd0000-0000-0000-0000-000000000003', 'e9f00000-0000-0000-0000-000000000002', 'https://c/p.jpg', 'https://c/t.jpg', 'image', 'sensitive', 'public', 'approved');
update public.posts set sensitive = true where id = 'e9fd0000-0000-0000-0000-000000000003';

create function pg_temp.be(_n text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', 'e9f00000-0000-0000-0000-0000000000' || _n, 'role', 'authenticated')::text, true)
$$;
create function pg_temp.mentions_to(_n text) returns integer language sql as $$
  select count(*)::int from public.notifications
   where user_id = ('e9f00000-0000-0000-0000-0000000000' || _n)::uuid and type = 'mention';
$$;
grant execute on function pg_temp.be(text) to authenticated;

-- 1. Mentions -----------------------------------------------------------------------
select pg_temp.be('02');
set local role authenticated;
select public.add_comment('e9fd0000-0000-0000-0000-000000000002', 'hey @arf_teen', null);
reset role;
select is(pg_temp.mentions_to('01'), 0, 'An adult''s @mention doesn''t reach a teen who doesn''t follow them');
insert into public.follows (follower_id, followee_id, status)
values ('e9f00000-0000-0000-0000-000000000001', 'e9f00000-0000-0000-0000-000000000002', 'accepted');
select pg_temp.be('02');
set local role authenticated;
select public.add_comment('e9fd0000-0000-0000-0000-000000000002', 'again @arf_teen', null);
reset role;
select is(pg_temp.mentions_to('01'), 1, 'Control: it does once the teen follows that adult');
select pg_temp.be('02');
set local role authenticated;
select public.add_comment('e9fd0000-0000-0000-0000-000000000002', 'hi @arf_adult2', null);
reset role;
select is(pg_temp.mentions_to('04'), 1, 'Control: adults still get mentions');

-- 2. Acting on a post you can't see -------------------------------------------------
select pg_temp.be('04');
set local role authenticated;
select throws_like($$ select public.record_swipe('e9fd0000-0000-0000-0000-000000000001', 'right') $$,
  '%post_not_available%', 'An adult can''t like a UK teen''s hidden post by its ID');
select throws_like($$ select public.add_comment('e9fd0000-0000-0000-0000-000000000001', 'hi', null) $$,
  '%post_not_available%', '...or comment on it');
select lives_ok($$ select public.record_swipe('e9fd0000-0000-0000-0000-000000000002', 'right') $$,
  'Control: an adult can like an adult''s public post');
reset role;
select pg_temp.be('05');
set local role authenticated;
select throws_like($$ select public.add_comment('e9fd0000-0000-0000-0000-000000000003', 'hi', null) $$,
  '%post_not_available%', 'A teen can''t comment on a sensitive post');
reset role;

-- 3. Teens keep their country -------------------------------------------------------
select pg_temp.be('01');
set local role authenticated;
select throws_like($$ select public.set_my_country('TH') $$, '%under-18s can''t change their country%',
  'A teen can''t change their country');
reset role;
select pg_temp.be('02');
set local role authenticated;
select lives_ok($$ select public.set_my_country('TH') $$, 'Control: an adult can');
reset role;

-- 4. Waiting accounts can't act -----------------------------------------------------
select pg_temp.be('03');
set local role authenticated;
select throws_like($$ select public.invite_to_follow('e9f00000-0000-0000-0000-000000000004') $$,
  '%awaiting_parent%', 'A waiting account can''t send follow invites');
select throws_like($$ select public.record_swipe('e9fd0000-0000-0000-0000-000000000002', 'right') $$,
  '%awaiting_parent%', '...or like posts');
select throws_like($$ update public.profiles set bio = 'hello' where id = auth.uid() $$,
  '%awaiting_parent%', '...or change their bio');
reset role;
select pg_temp.be('05');
set local role authenticated;
select lives_ok($$ update public.profiles set bio = 'hello' where id = auth.uid() $$,
  'Control: an active teen can change their bio');
reset role;

-- 5. Following deck: no sensitive posts for teens -----------------------------------
select pg_temp.be('01');
set local role authenticated;
select ok(not exists (select 1 from public.get_following_deck(50, '{}') d where d.id = 'e9fd0000-0000-0000-0000-000000000003'),
  'A teen''s Following deck never has a sensitive post');
reset role;
insert into public.follows (follower_id, followee_id, status)
values ('e9f00000-0000-0000-0000-000000000004', 'e9f00000-0000-0000-0000-000000000002', 'accepted');
select pg_temp.be('04');
set local role authenticated;
select ok(exists (select 1 from public.get_following_deck(50, '{}') d where d.id = 'e9fd0000-0000-0000-0000-000000000003'),
  'Control: an adult''s does');
reset role;

-- 6. Likers list: never under-18s -----------------------------------------------------
select pg_temp.be('05');
set local role authenticated;
select public.record_swipe('e9fd0000-0000-0000-0000-000000000002', 'right');
reset role;
select pg_temp.be('02');
set local role authenticated;
select ok(not exists (select 1 from public.get_post_likers('e9fd0000-0000-0000-0000-000000000002') l where l.handle = 'arf_thai'),
  'A teen who liked a post isn''t in its likers list');
select ok(exists (select 1 from public.get_post_likers('e9fd0000-0000-0000-0000-000000000002') l where l.handle = 'arf_adult2'),
  'Control: an adult who liked it is');
reset role;

-- 7. Search: no follower count for a shielded teen ------------------------------------
select pg_temp.be('02');
set local role authenticated;
select is((select follower_count from public.search_accounts('arf_teen') s where s.handle = 'arf_teen'), null::integer,
  'An adult who isn''t an accepted follower doesn''t see a UK teen''s follower count');
reset role;

-- 8 and 9. Helpers and test accounts --------------------------------------------------
select ok(not has_function_privilege('authenticated', 'public._teen_rule(uuid, text)', 'execute'),
  'Signed-in users can''t ask _teen_rule about someone');
insert into public.account_country_checks (user_id, internet) values ('e9f00000-0000-0000-0000-000000000005', 'GB');
insert into public.test_accounts (user_id, note) values ('e9f00000-0000-0000-0000-000000000005', 'test');
select ok(not public._teen_rule('e9f00000-0000-0000-0000-000000000005', 'no_suggestions'),
  'A test account in Thailand gets Thailand''s rules even when seen from the UK');

select * from finish();
rollback;
