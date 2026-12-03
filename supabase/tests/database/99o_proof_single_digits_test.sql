-- Proof videos ask for five single digits (20261203150000_proof_single_digits), and they
-- still change every time. A document has no numbers at all.

begin;

create extension if not exists pgtap with schema extensions;

select plan(4);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
values ('00000000-0000-0000-0000-000000000000', 'e9e10000-0000-0000-0000-000000000001',
        'authenticated', 'authenticated', 'psd-1@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}');
insert into public.profiles (id, handle, display_name, date_of_birth, country)
values ('e9e10000-0000-0000-0000-000000000001', 'psd_adult', 'PSD adult', '1990-01-01', 'GB');
update public.profiles set account_status = 'active' where handle = 'psd_adult';
insert into public.tick_requests (user_id, known_as) values ('e9e10000-0000-0000-0000-000000000001', 'PSD adult');

select set_config('request.jwt.claims',
  json_build_object('sub', 'e9e10000-0000-0000-0000-000000000001', 'role', 'authenticated')::text, true);

create temp table psd_nums (n text);
grant insert, select on psd_nums to authenticated;

set local role authenticated;
insert into psd_nums select public.begin_proof('person', null, 'video') ->> 'numbers' from generate_series(1, 5);
reset role;

select is((select count(*)::int from psd_nums where n ~ '^[0-9] [0-9] [0-9] [0-9] [0-9]$'), 5,
  'Every proof video asks for five single digits, like "4 7 1 9 3"');
select ok((select count(distinct n) > 1 from psd_nums),
  'Control: the digits change from one video to the next');

set local role authenticated;
select is(public.begin_proof('person', null, 'document') ->> 'numbers', null,
  'Control: a document has no numbers to say');
reset role;

select is((select count(*)::int from public.proof_files
            where user_id = 'e9e10000-0000-0000-0000-000000000001' and kind = 'video'
              and numbers ~ '^[0-9] [0-9] [0-9] [0-9] [0-9]$'), 5,
  'The digits shown are the ones kept for the Phixr team to check');

select * from finish();
rollback;
