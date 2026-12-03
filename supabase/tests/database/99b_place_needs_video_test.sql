-- Approving a place needs a walkthrough video (20261202090000): a document, or a video
-- that hasn't finished uploading, isn't enough. Asking for more and rejecting still work
-- without one. Each refusal has a matching approval once the video is there.

begin;

create extension if not exists pgtap with schema extensions;

select plan(10);

-- Staff (Sam) and a business (Bea) whose company is approved.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'f8000000-0000-0000-0000-000000000001',
   'authenticated', 'authenticated', 'pnv-staff@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'f8000000-0000-0000-0000-000000000002',
   'authenticated', 'authenticated', 'pnv-biz@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}');
insert into public.profiles (id, handle, display_name, date_of_birth) values
  ('f8000000-0000-0000-0000-000000000001', 'pnv_staff', 'Staff', '1990-01-01'),
  ('f8000000-0000-0000-0000-000000000002', 'pnv_biz',   'Bea Bakes', '1990-01-01');
update public.profiles set account_type = 'business' where id = 'f8000000-0000-0000-0000-000000000002';
insert into public.admin_users (user_id, role, display_name)
values ('f8000000-0000-0000-0000-000000000001', 'admin', 'Staff');
insert into public.business_applications (business_id, status, trading_name)
values ('f8000000-0000-0000-0000-000000000002', 'approved', 'Bea Bakes');

-- Two listed shops she claims, and one place she added herself.
insert into public.venues (id, provider, provider_place_id, name, lat, lon, address) values
  ('f8a00000-0000-0000-0000-000000000001', 'google', 'pnv-1', 'Bea Bakes', 53.45, -2.22, '1 Test Street, Manchester'),
  ('f8a00000-0000-0000-0000-000000000002', 'google', 'pnv-2', 'Bea Bakes Two', 53.46, -2.23, '2 Test Street, Manchester');
insert into public.business_venues (business_id, venue_id, verified, review_status) values
  ('f8000000-0000-0000-0000-000000000002', 'f8a00000-0000-0000-0000-000000000001', false, 'waiting'),
  ('f8000000-0000-0000-0000-000000000002', 'f8a00000-0000-0000-0000-000000000002', false, 'waiting');
insert into public.business_places (id, business_id, name, address, lat, lon, kind, category_group, status)
values ('f8b00000-0000-0000-0000-000000000001', 'f8000000-0000-0000-0000-000000000002',
        'Bea Bakes Kitchen', '3 Test Street, Manchester', 53.47, -2.24, 'open', 'food', 'waiting');

-- Proof: a document for claim 1, a video still uploading for claim 1.
insert into public.proof_files (user_id, subject, subject_id, kind, doc_type, path, status) values
  ('f8000000-0000-0000-0000-000000000002', 'claim', 'f8a00000-0000-0000-0000-000000000001', 'document', 'Lease or bill for this place', 'x/doc', 'ready'),
  ('f8000000-0000-0000-0000-000000000002', 'claim', 'f8a00000-0000-0000-0000-000000000001', 'video', null, 'x/vid', 'pending');

-- Claims of listed places.
select throws_like(
  $$ select public.decide_business_claim('f8000000-0000-0000-0000-000000000002', 'f8a00000-0000-0000-0000-000000000001',
       'f8000000-0000-0000-0000-000000000001', 'approved') $$,
  '%needs a walkthrough video%',
  'A claim with only a bill, and a video still uploading, can''t be approved');
select lives_ok(
  $$ select public.decide_business_claim('f8000000-0000-0000-0000-000000000002', 'f8a00000-0000-0000-0000-000000000002',
       'f8000000-0000-0000-0000-000000000001', 'more_info', 'Please record the walkthrough video') $$,
  'Asking for more needs no video');
select lives_ok(
  $$ select public.decide_business_claim('f8000000-0000-0000-0000-000000000002', 'f8a00000-0000-0000-0000-000000000002',
       'f8000000-0000-0000-0000-000000000001', 'rejected', 'Not yours') $$,
  'Rejecting needs no video');

update public.proof_files set status = 'ready'
 where subject = 'claim' and subject_id = 'f8a00000-0000-0000-0000-000000000001' and kind = 'video';
select lives_ok(
  $$ select public.decide_business_claim('f8000000-0000-0000-0000-000000000002', 'f8a00000-0000-0000-0000-000000000001',
       'f8000000-0000-0000-0000-000000000001', 'approved') $$,
  'Once the video has finished uploading, the claim can be approved');
select ok((select verified from public.business_venues
            where business_id = 'f8000000-0000-0000-0000-000000000002' and venue_id = 'f8a00000-0000-0000-0000-000000000001'),
  '...and it is approved');

-- A video for another place doesn't count.
insert into public.proof_files (user_id, subject, subject_id, kind, path, status) values
  ('f8000000-0000-0000-0000-000000000002', 'claim', 'f8a00000-0000-0000-0000-000000000001', 'video', 'x/vid2', 'ready');

-- Places she added herself.
select throws_like(
  $$ select public.decide_business_place('f8b00000-0000-0000-0000-000000000001', 'f8000000-0000-0000-0000-000000000001', 'approved') $$,
  '%needs a walkthrough video%',
  'An added place with no video of its own can''t be approved (another place''s video doesn''t count)');
select lives_ok(
  $$ select public.decide_business_place('f8b00000-0000-0000-0000-000000000001', 'f8000000-0000-0000-0000-000000000001', 'more_info', 'Record the video please') $$,
  'Asking for more on an added place needs no video');
insert into public.proof_files (user_id, subject, subject_id, kind, path, status) values
  ('f8000000-0000-0000-0000-000000000002', 'place', 'f8b00000-0000-0000-0000-000000000001', 'video', 'x/vid3', 'ready');
select lives_ok(
  $$ select public.decide_business_place('f8b00000-0000-0000-0000-000000000001', 'f8000000-0000-0000-0000-000000000001', 'approved') $$,
  'With its own video, the added place can be approved');
select is((select status from public.business_places where id = 'f8b00000-0000-0000-0000-000000000001'), 'approved',
  '...and it is approved');

select ok(not has_function_privilege('authenticated', 'public._has_walkthrough_video(uuid, text, uuid)', 'execute'),
  'The video check is internal: signed-in people can''t call it');

select * from finish();

rollback;
