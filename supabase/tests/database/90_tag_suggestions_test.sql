-- People to tag after "@" in a comment: only people you follow or who follow you, never
-- blocked or closed accounts or follow requests, and on a post only people who can see it.

begin;

create extension if not exists pgtap with schema extensions;

select plan(14);

-- me (private, so a follow request to me stays a request), and the people around me.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('a9000000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'tag-' || n || '@test.local', 'x', now(), now(), now(),
       '{"provider":"email"}', '{}'
  from unnest(array['01','02','03','04','05','06','07','08','09']) as n;

insert into public.profiles (id, handle, display_name, date_of_birth, is_private) values
  ('a9000000-0000-0000-0000-000000000001', 'tag_me',  'Me',        '1990-01-01', true),
  ('a9000000-0000-0000-0000-000000000002', 'tag_mia', 'Mia Zebra', '1990-01-01', false), -- we follow each other
  ('a9000000-0000-0000-0000-000000000003', 'tag_pat', 'Pat',       '1990-01-01', true),  -- we follow each other; private account
  ('a9000000-0000-0000-0000-000000000004', 'tag_fay', 'Fay',       '1990-01-01', false), -- I follow her
  ('a9000000-0000-0000-0000-000000000005', 'tag_rob', 'Rob',       '1990-01-01', false), -- he follows me
  ('a9000000-0000-0000-0000-000000000006', 'tag_pen', 'Pen',       '1990-01-01', false), -- asked to follow me, not accepted
  ('a9000000-0000-0000-0000-000000000007', 'tag_bea', 'Bea',       '1990-01-01', false), -- we follow each other; I blocked her
  ('a9000000-0000-0000-0000-000000000008', 'tag_sue', 'Sue',       '1990-01-01', false), -- we follow each other; suspended
  ('a9000000-0000-0000-0000-000000000009', 'tag_str', 'Stranger',  '1990-01-01', true);  -- no link to me

insert into public.follows (follower_id, followee_id, status) values
  ('a9000000-0000-0000-0000-000000000001', 'a9000000-0000-0000-0000-000000000002', 'accepted'),
  ('a9000000-0000-0000-0000-000000000002', 'a9000000-0000-0000-0000-000000000001', 'accepted'),
  ('a9000000-0000-0000-0000-000000000001', 'a9000000-0000-0000-0000-000000000003', 'accepted'),
  ('a9000000-0000-0000-0000-000000000003', 'a9000000-0000-0000-0000-000000000001', 'accepted'),
  ('a9000000-0000-0000-0000-000000000001', 'a9000000-0000-0000-0000-000000000004', 'accepted'),
  ('a9000000-0000-0000-0000-000000000005', 'a9000000-0000-0000-0000-000000000001', 'accepted'),
  ('a9000000-0000-0000-0000-000000000006', 'a9000000-0000-0000-0000-000000000001', 'pending'),
  ('a9000000-0000-0000-0000-000000000001', 'a9000000-0000-0000-0000-000000000007', 'accepted'),
  ('a9000000-0000-0000-0000-000000000007', 'a9000000-0000-0000-0000-000000000001', 'accepted'),
  ('a9000000-0000-0000-0000-000000000001', 'a9000000-0000-0000-0000-000000000008', 'accepted'),
  ('a9000000-0000-0000-0000-000000000008', 'a9000000-0000-0000-0000-000000000001', 'accepted');
insert into public.blocks (blocker_id, blocked_id)
values ('a9000000-0000-0000-0000-000000000001', 'a9000000-0000-0000-0000-000000000007');
update public.profiles set account_status = 'suspended' where id = 'a9000000-0000-0000-0000-000000000008';

-- My followers-only post, and the stranger's followers-only post (which I can't see).
insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status)
values ('d9000000-0000-0000-0000-000000000001', 'a9000000-0000-0000-0000-000000000001',
        'https://cdn.test/t1.jpg', 'https://cdn.test/t1_t.jpg', 'image', '', 'private', 'approved'),
       ('d9000000-0000-0000-0000-000000000002', 'a9000000-0000-0000-0000-000000000009',
        'https://cdn.test/t2.jpg', 'https://cdn.test/t2_t.jpg', 'image', '', 'private', 'approved');

-- The list, as one comma-separated string of handles in order.
create function pg_temp.tags(_q text, _post uuid default null, _limit integer default 6)
returns text language sql as $$
  select coalesce(string_agg(t.handle, ',' order by t.ord), '')
    from (select s.handle, row_number() over () as ord
            from public.tag_suggestions(_q, _post, _limit) s) t
$$;
grant execute on function pg_temp.tags(text, uuid, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- Who may call it.
-- ---------------------------------------------------------------------------
select ok(not has_function_privilege('anon', 'public.tag_suggestions(text, uuid, integer)', 'execute'),
  'Signed-out visitors cannot call it');
select ok(has_function_privilege('authenticated', 'public.tag_suggestions(text, uuid, integer)', 'execute'),
  'Signed-in users can');

-- ---------------------------------------------------------------------------
-- As me.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"a9000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

select is(pg_temp.tags(''), 'tag_mia,tag_pat,tag_fay,tag_rob',
  'Just "@": people who follow each other with me first, then people I follow, then my followers; '
  || 'no follow requests, blocked, suspended or unconnected accounts');
select is((select string_agg(s.relation, ',' order by s.handle) from public.tag_suggestions('') s),
  'following,mutual,mutual,follower', 'Each person says how they''re linked to me');
select is(pg_temp.tags('tag_p'), 'tag_pat', 'Typing more letters narrows the list');
select is(pg_temp.tags('TAG_R'), 'tag_rob', 'Upper or lower case doesn''t matter');
select is(pg_temp.tags('zeb'), 'tag_mia', 'A word in the display name matches too');
select is(pg_temp.tags('t_g'), '', 'An underscore is a real underscore, not a wildcard');
select is(pg_temp.tags('%'), '', 'So is a percent sign');
select is(pg_temp.tags('', null, 2), 'tag_mia,tag_pat', 'The list stops at the limit');

select is(pg_temp.tags('', 'd9000000-0000-0000-0000-000000000001'), 'tag_mia,tag_pat,tag_rob',
  'On my followers-only post, someone I follow who doesn''t follow me is left out');
select is(pg_temp.tags('', 'd9000000-0000-0000-0000-000000000002'), '',
  'On a post I can''t see, the list is empty');

-- ---------------------------------------------------------------------------
-- As the blocked person: she can't see me in her list either.
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"a9000000-0000-0000-0000-000000000007","role":"authenticated"}', true);
select is(pg_temp.tags('tag_m'), '', 'A block works both ways');

-- Signed in as nobody.
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select is(pg_temp.tags(''), '', 'No user, no list');

reset role;

select * from finish();

rollback;
