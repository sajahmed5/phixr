-- 20261203160000_proof_two_clips: proof videos in two linked clips, and a live video
-- before a business application can be sent. Each rule has a control showing the normal
-- case still works.

begin;

create extension if not exists pgtap with schema extensions;

select plan(15);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('e9f10000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'ptc-' || n || '@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}'
  from unnest(array['01','02']) n;
-- 01 a business, 02 someone else
insert into public.profiles (id, handle, display_name, date_of_birth, country) values
  ('e9f10000-0000-0000-0000-000000000001', 'ptc_biz', 'PTC biz', '1990-01-01', 'GB'),
  ('e9f10000-0000-0000-0000-000000000002', 'ptc_other', 'PTC other', '1990-01-01', 'GB');
update public.profiles set account_status = 'active' where handle like 'ptc_%';
update public.profiles set account_type = 'business' where handle = 'ptc_biz';

create temp table ptc (k text primary key, v uuid);
grant all on ptc to authenticated;

create function pg_temp.be(_n text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', 'e9f10000-0000-0000-0000-0000000000' || _n, 'role', 'authenticated')::text, true)
$$;

select pg_temp.be('01');
set local role authenticated;
select public.save_business_application('{"trading_name":"PTC","registered_name":"PTC Ltd","business_type":"Care",
  "works":["office"],"country":"GB"}');

-- 1. No live video, no sending ---------------------------------------------------------
select throws_like($$ select public.submit_business_application() $$, '%missing video%',
  'A business application can''t be sent without a live video');
insert into ptc select 'doc', (public.begin_proof('company', null, 'document', 'Licence or certificate') ->> 'id')::uuid;
reset role;
update public.proof_files set status = 'ready' where id = (select v from ptc where k = 'doc');
set local role authenticated;
select throws_like($$ select public.submit_business_application() $$, '%missing video%',
  'A document alone isn''t enough');

-- 2. Two clips --------------------------------------------------------------------------
insert into ptc select 'c1', (public.begin_proof('company', null, 'video') ->> 'id')::uuid;
select throws_like($$ select public.continue_proof((select v from ptc where k = 'c1')) $$, '%took too long%',
  'Clip 2 can''t start before clip 1 is recorded');
select public.recorded_proof((select v from ptc where k = 'c1'));
insert into ptc select 'c2', (public.continue_proof((select v from ptc where k = 'c1')) ->> 'id')::uuid;
reset role;
select ok((select part_of = (select v from ptc where k = 'c1') and numbers is null and kind = 'video'
             from public.proof_files where id = (select v from ptc where k = 'c2')),
  'Control: straight after clip 1, clip 2 starts, tied to it');
set local role authenticated;
select throws_like($$ select public.continue_proof((select v from ptc where k = 'c1')) $$, '%not open%',
  'Only one clip 2');
select throws_like($$ select public.continue_proof((select v from ptc where k = 'doc')) $$, '%not open%',
  'A document can''t have a clip 2');
reset role;

-- Someone else can't add to it.
select pg_temp.be('02');
set local role authenticated;
select throws_like($$ select public.continue_proof((select v from ptc where k = 'c1')) $$, '%not open%',
  'Nobody else can add a clip 2');
reset role;

-- Too slow: clip 1 ended a minute ago.
select pg_temp.be('01');
set local role authenticated;
insert into ptc select 'slow', (public.begin_proof('company', null, 'video') ->> 'id')::uuid;
select public.recorded_proof((select v from ptc where k = 'slow'));
reset role;
update public.proof_files set recorded_at = now() - interval '1 minute' where id = (select v from ptc where k = 'slow');
set local role authenticated;
select throws_like($$ select public.continue_proof((select v from ptc where k = 'slow')) $$, '%took too long%',
  'Clip 2 must follow on within seconds');
reset role;

-- Both clips arrive.
update public.proof_files set status = 'ready' where id in (select v from ptc where k in ('c1', 'c2'));
set local role authenticated;
select is((select count(*)::int from jsonb_array_elements(public.get_my_proofs('company')) e where e ->> 'kind' = 'video'), 1,
  'The app lists the pair as one video');

-- 3. With a video it can be sent --------------------------------------------------------
select lives_ok($$ select public.submit_business_application() $$,
  'Control: with a live video the application is sent');
reset role;

-- 4. Removing clip 1 removes clip 2 ---------------------------------------------------------
update public.business_applications set status = 'more_info'
 where business_id = 'e9f10000-0000-0000-0000-000000000001';
set local role authenticated;
select public.remove_proof((select v from ptc where k = 'c1'));
reset role;
select is((select status from public.proof_files where id = (select v from ptc where k = 'c2')), 'removed',
  'Removing the video removes both clips');

-- 5. A person's tick video stays one selfie clip -----------------------------------------
insert into public.tick_requests (user_id, known_as) values ('e9f10000-0000-0000-0000-000000000002', 'PTC other');
select pg_temp.be('02');
set local role authenticated;
insert into ptc select 'p1', (public.begin_proof('person', null, 'video') ->> 'id')::uuid;
select public.recorded_proof((select v from ptc where k = 'p1'));
select throws_like($$ select public.continue_proof((select v from ptc where k = 'p1')) $$, '%not open%',
  'A person''s tick video has no clip 2');
reset role;

-- 6. A place's walkthrough needs the clip with the numbers ------------------------------
insert into public.proof_files (id, user_id, subject, subject_id, kind, path, numbers, status) values
  ('e9f20000-0000-0000-0000-000000000001', 'e9f10000-0000-0000-0000-000000000001', 'place',
   'e9f30000-0000-0000-0000-000000000001', 'video', 'ptc/w1.mp4', '1 2 3 4 5', 'pending');
insert into public.proof_files (user_id, subject, subject_id, kind, path, part_of, status) values
  ('e9f10000-0000-0000-0000-000000000001', 'place', 'e9f30000-0000-0000-0000-000000000001', 'video',
   'ptc/w2.mp4', 'e9f20000-0000-0000-0000-000000000001', 'ready');
select ok(not public._has_walkthrough_video('e9f10000-0000-0000-0000-000000000001', 'place',
                                            'e9f30000-0000-0000-0000-000000000001'),
  'Clip 2 alone doesn''t count as a walkthrough');
update public.proof_files set status = 'ready' where id = 'e9f20000-0000-0000-0000-000000000001';
select ok(public._has_walkthrough_video('e9f10000-0000-0000-0000-000000000001', 'place',
                                        'e9f30000-0000-0000-0000-000000000001'),
  'Control: with the numbers clip it does');

select ok(not has_function_privilege('anon', 'public.continue_proof(uuid, double precision, double precision)', 'execute'),
  'Signed-out visitors can''t call it');

select * from finish();
rollback;
