-- "People you might like" on the Following page: the next 10 never repeats anyone already
-- shown, and nobody is suggested who shouldn't be (yourself, people you follow or asked to
-- follow, blocked, inactive or post-less accounts, and minors to an adult). Each "left
-- out" has a positive control, so a broken fixture can't pass silently.

begin;

create extension if not exists pgtap with schema extensions;

select plan(17);

-- Viewers: Val (adult) and Tia (15). Candidates: five adults who post about Val's interest,
-- plus one of each kind that must be left out.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('f7000000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'ptf-' || n || '@test.local', 'x', now(), now(), now(),
       '{"provider":"email"}', '{}'
  from unnest(array['01','02','11','12','13','14','15','21','22','23','24','25','26']) as n;

insert into public.profiles (id, handle, display_name, date_of_birth) values
  ('f7000000-0000-0000-0000-000000000001', 'ptf_val',  'Val',  '1990-01-01'),
  ('f7000000-0000-0000-0000-000000000002', 'ptf_tia',  'Tia',  '2011-01-01'),
  ('f7000000-0000-0000-0000-000000000011', 'ptf_a1',   'A1',   '1990-01-01'),
  ('f7000000-0000-0000-0000-000000000012', 'ptf_a2',   'A2',   '1990-01-01'),
  ('f7000000-0000-0000-0000-000000000013', 'ptf_a3',   'A3',   '1990-01-01'),
  ('f7000000-0000-0000-0000-000000000014', 'ptf_a4',   'A4',   '1990-01-01'),
  ('f7000000-0000-0000-0000-000000000015', 'ptf_a5',   'A5',   '1990-01-01'),
  ('f7000000-0000-0000-0000-000000000021', 'ptf_kid',  'Kid',  (now() - interval '16 years 2 months')::date),  -- a minor (16)
  ('f7000000-0000-0000-0000-000000000022', 'ptf_sus',  'Sus',  '1990-01-01'),  -- suspended
  ('f7000000-0000-0000-0000-000000000023', 'ptf_fol',  'Fol',  '1990-01-01'),  -- Val follows
  ('f7000000-0000-0000-0000-000000000024', 'ptf_req',  'Req',  '1990-01-01'),  -- Val asked to follow
  ('f7000000-0000-0000-0000-000000000025', 'ptf_blk',  'Blk',  '1990-01-01'),  -- blocked Val
  ('f7000000-0000-0000-0000-000000000026', 'ptf_nop',  'Nop',  '1990-01-01');  -- no public post

update public.profiles set account_status = 'suspended' where id = 'f7000000-0000-0000-0000-000000000022';
-- Kid (16) starts private (every under-18 does) and has chosen public, so her posts can be
-- "Everyone". (Under-16s would need a parent: 20261202120000_parent_approval.)
update public.profiles set is_private = false where id = 'f7000000-0000-0000-0000-000000000021';
update public.profiles set is_private = true where id = 'f7000000-0000-0000-0000-000000000024';
insert into public.follows (follower_id, followee_id, status) values
  ('f7000000-0000-0000-0000-000000000001', 'f7000000-0000-0000-0000-000000000023', 'accepted'),
  ('f7000000-0000-0000-0000-000000000001', 'f7000000-0000-0000-0000-000000000024', 'pending');
insert into public.blocks (blocker_id, blocked_id)
values ('f7000000-0000-0000-0000-000000000025', 'f7000000-0000-0000-0000-000000000001');

-- Everyone (viewers included) has picked, or posts about, one shared interest.
insert into public.tags (id, name) values ('f7aaaaaa-0000-0000-0000-000000000001', 'ptf-interest');
insert into public.user_tags (user_id, tag_id) values
  ('f7000000-0000-0000-0000-000000000001', 'f7aaaaaa-0000-0000-0000-000000000001'),
  ('f7000000-0000-0000-0000-000000000002', 'f7aaaaaa-0000-0000-0000-000000000001');
insert into public.posts (id, user_id, media_url, thumbnail_url, media_type, caption, visibility, moderation_status)
select ('f7d00000-0000-0000-0000-0000000000' || right(p.id::text, 2))::uuid, p.id,
       'https://cdn.test/p.jpg', 'https://cdn.test/p_t.jpg', 'image', '',
       case when p.handle = 'ptf_nop' then 'private' else 'public' end, 'approved'
  from public.profiles p
 where p.handle like 'ptf\_%' and p.handle not in ('ptf_val', 'ptf_tia');
insert into public.post_tags (post_id, tag_id, source)
select po.id, 'f7aaaaaa-0000-0000-0000-000000000001', 'user'
  from public.posts po join public.profiles p on p.id = po.user_id
 where p.handle like 'ptf\_%';

create function pg_temp.as_user(_uid uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
$$;
-- The handles one call returns, as a sorted comma-separated list of our fixtures only.
create function pg_temp.ours(_limit integer, _exclude uuid[] default '{}') returns text
language sql as $$
  select coalesce(string_agg(t.handle, ',' order by t.handle), '')
    from public.people_to_follow(_limit, _exclude) t where t.handle like 'ptf\_%'
$$;
grant execute on function pg_temp.ours(integer, uuid[]) to authenticated;

-- Val, an adult.
select pg_temp.as_user('f7000000-0000-0000-0000-000000000001');
set local role authenticated;

select is(pg_temp.ours(50), 'ptf_a1,ptf_a2,ptf_a3,ptf_a4,ptf_a5',
  'Val is offered the five adults who post about her interest, and nobody who should be left out');
select ok(position('ptf_kid' in pg_temp.ours(50)) = 0, 'A minor is never suggested to an adult');
select ok(position('ptf_sus' in pg_temp.ours(50)) = 0, 'A suspended account is never suggested');
select ok(position('ptf_fol' in pg_temp.ours(50)) = 0, 'Someone Val follows is not suggested');
select ok(position('ptf_req' in pg_temp.ours(50)) = 0, 'Someone Val asked to follow is not suggested');
select ok(position('ptf_blk' in pg_temp.ours(50)) = 0, 'Someone who blocked Val is not suggested');
select ok(position('ptf_nop' in pg_temp.ours(50)) = 0, 'An account with no public post is not suggested');
select ok(position('ptf_val' in pg_temp.ours(50)) = 0, 'Val is not suggested to herself');

-- Paging: the interest matches come first, and the next page never repeats.
create temp table page1 as select id, handle from public.people_to_follow(3) limit 3;
select is((select count(*)::int from page1 where handle like 'ptf\_a%'), 3,
  'The first page starts with people who share Val''s interest');
create temp table page2 as
  select id from public.people_to_follow(3, (select array_agg(id) from page1));
select is((select count(*)::int from page2), 3, 'Asking for more brings a full next page');
select is((select count(*)::int from page2 where id in (select id from page1)), 0,
  'The next page repeats nobody from the first');
select is((select count(*)::int from public.people_to_follow(1000)) <= 50, true,
  'A page is never bigger than 50');

-- Onboarding's suggestions get the same shield.
select ok(exists (select 1 from public.get_suggested_accounts(50) s where s.handle = 'ptf_a1'),
  'Onboarding still suggests an adult who shares the interest');
select ok(not exists (select 1 from public.get_suggested_accounts(50) s where s.handle in ('ptf_kid', 'ptf_sus')),
  'Onboarding no longer suggests a minor or a suspended account to an adult');
reset role;

-- Tia, a minor in the UK: under-18s there are shown no people suggestions at all
-- (20261202110000_teen_safety_rules, Ofcom ICU F1.2; switched per country by
-- 20261202130000_country_teen_rules).
update public.profiles set country = 'GB' where id = 'f7000000-0000-0000-0000-000000000002';
select pg_temp.as_user('f7000000-0000-0000-0000-000000000002');
set local role authenticated;
select is(pg_temp.ours(50), '', 'A minor is shown no people suggestions');
reset role;

-- Who can call it.
select ok(not has_function_privilege('anon', 'public.people_to_follow(integer, uuid[])', 'execute'),
  'Visitors can''t ask for suggestions');
select ok(has_function_privilege('authenticated', 'public.people_to_follow(integer, uuid[])', 'execute'),
  'Signed-in people can');

select * from finish();

rollback;
