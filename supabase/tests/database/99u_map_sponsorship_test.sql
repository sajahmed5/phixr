-- 20261204100000_map_sponsorship: businesses buy a sponsored spot on the map themselves.
--  * Only a business, for a place it has verified, can start an order; the price comes
--    from settings, never from the app.
--  * Only the server can put a spot live, once per payment, and only for what was paid.
--  * A spot is shown only to people inside the area the business paid for: a New York
--    place never reaches someone in Manchester, and a 1-mile spot doesn't reach someone
--    5 miles away. Controls show the same people do see spots inside their area.
--  * Browsing the map shows at most 1, and spots take turns.

begin;

create extension if not exists pgtap with schema extensions;

select plan(21);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                        created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select '00000000-0000-0000-0000-000000000000', ('e9a20000-0000-0000-0000-0000000000' || n)::uuid,
       'authenticated', 'authenticated', 'msp-' || n || '@test.local', 'x', now(), now(), now(), '{"provider":"email"}', '{}'
  from unnest(array['01','02','03','04','05','06']) n;
-- 01 Manchester café (business), 02 New York pizza (business), 03 second Manchester café
-- (business), 04 a personal account, 05 viewer in Manchester, 06 viewer ~5 miles north
insert into public.profiles (id, handle, display_name, date_of_birth, country) values
  ('e9a20000-0000-0000-0000-000000000001', 'msp_cafe', 'Café', '1980-01-01', 'GB'),
  ('e9a20000-0000-0000-0000-000000000002', 'msp_nypizza', 'NY Pizza', '1980-01-01', 'US'),
  ('e9a20000-0000-0000-0000-000000000003', 'msp_cafe2', 'Café 2', '1980-01-01', 'GB'),
  ('e9a20000-0000-0000-0000-000000000004', 'msp_person', 'Person', '1990-01-01', 'GB'),
  ('e9a20000-0000-0000-0000-000000000005', 'msp_viewer', 'Viewer', '1990-01-01', 'GB'),
  ('e9a20000-0000-0000-0000-000000000006', 'msp_far', 'Far viewer', '1990-01-01', 'GB');
update public.profiles set account_status = 'active' where handle like 'msp_%';
update public.profiles set account_type = 'business'
 where id in ('e9a20000-0000-0000-0000-000000000001', 'e9a20000-0000-0000-0000-000000000002',
              'e9a20000-0000-0000-0000-000000000003');
-- Where the viewers search from (stored encrypted, as the app does).
update public.profiles set search_center_enc = public._enc('POINT(-2.2000 53.4600)'), search_radius_miles = 10
 where id = 'e9a20000-0000-0000-0000-000000000005';
update public.profiles set search_center_enc = public._enc('POINT(-2.2000 53.5300)'), search_radius_miles = 10
 where id = 'e9a20000-0000-0000-0000-000000000006';

insert into public.venues (id, provider, provider_place_id, name, category, lat, lon) values
  ('e9a3a000-0000-0000-0000-000000000001', 'test', 'msp-1', 'Test Café', 'cafe', 53.4605, -2.2005),
  ('e9a3a000-0000-0000-0000-000000000002', 'test', 'msp-2', 'NY Pizza', 'restaurant', 40.7300, -73.9900),
  ('e9a3a000-0000-0000-0000-000000000003', 'test', 'msp-3', 'Second Café', 'cafe', 53.4620, -2.2050),
  ('e9a3a000-0000-0000-0000-000000000004', 'test', 'msp-4', 'Not Mine', 'cafe', 53.4610, -2.2010);
insert into public.business_venues (business_id, venue_id, verified) values
  ('e9a20000-0000-0000-0000-000000000001', 'e9a3a000-0000-0000-0000-000000000001', true),
  ('e9a20000-0000-0000-0000-000000000002', 'e9a3a000-0000-0000-0000-000000000002', true),
  ('e9a20000-0000-0000-0000-000000000003', 'e9a3a000-0000-0000-0000-000000000003', true),
  ('e9a20000-0000-0000-0000-000000000001', 'e9a3a000-0000-0000-0000-000000000004', false);

create function pg_temp.be(_n text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', 'e9a20000-0000-0000-0000-0000000000' || _n, 'role', 'authenticated')::text, true)
$$;
grant execute on function pg_temp.be(text) to authenticated;

-- 1. Who may start an order ------------------------------------------------------------
select pg_temp.be('04');
set local role authenticated;
select throws_like($$ select public.create_sponsor_order('e9a3a000-0000-0000-0000-000000000001', 5, 1, '{coffee}', 'stripe') $$,
  '%business account%', 'A personal account cannot buy a sponsored spot');
reset role;

select pg_temp.be('01');
set local role authenticated;
select throws_like($$ select public.create_sponsor_order('e9a3a000-0000-0000-0000-000000000004', 5, 1, '{coffee}', 'stripe') $$,
  '%verified%', 'A business cannot promote a place it has not verified');
select throws_like($$ select public.create_sponsor_order('e9a3a000-0000-0000-0000-000000000001', 7, 1, '{coffee}', 'stripe') $$,
  '%bad area%', 'Only the four areas can be bought');
select throws_like($$ select public.create_sponsor_order('e9a3a000-0000-0000-0000-000000000001', 5, 9, '{coffee}', 'stripe') $$,
  '%weeks%', 'No more weeks than the setting allows');
create temp table o1 as
  select public.create_sponsor_order('e9a3a000-0000-0000-0000-000000000001', 1, 2,
    array[' Coffee ', 'coffee', 'x', 'Breakfast'], 'stripe') as j;
reset role;

select is((select (j ->> 'amount_pence')::int from o1), 3000,
  'The price comes from settings: 1 mile is £15 a week, so 2 weeks is £30');
select is((select j -> 'keywords' from o1), '["coffee", "breakfast"]'::jsonb,
  'Search words are tidied: lower case, no repeats, nothing too short');
select is((select status from public.sponsor_orders where id = (select (j ->> 'order_id')::uuid from o1)), 'pending',
  'An order is only pending until the payment is seen');

-- 2. Only the server can put it live, once, for what was paid ----------------------------
select ok(not has_function_privilege('authenticated', 'public.fulfil_sponsor_order(uuid, text, integer, integer)', 'execute'),
  'The app cannot mark an order paid');
select public.attach_sponsor_checkout((select (j ->> 'order_id')::uuid from o1), 'cs_test_1');
select throws_like($$ select public.fulfil_sponsor_order((select (j ->> 'order_id')::uuid from o1), 'cs_test_1', 100, 2) $$,
  '%paid 100%', 'A payment for the wrong amount does not put the spot live');
create temp table s1 as
  select public.fulfil_sponsor_order((select (j ->> 'order_id')::uuid from o1), 'cs_test_1', 3000, 2) as sid;
select ok((select ends_at - starts_at = interval '14 days' and radius_miles = 1
             from public.sponsored_search where id = (select sid from s1)),
  'Once paid, the spot runs for the 2 weeks bought, for the 1-mile area');
select is(public.fulfil_sponsor_order((select (j ->> 'order_id')::uuid from o1), 'cs_test_1', 3000, 2), (select sid from s1),
  'The same payment seen twice makes one spot, not two');

-- New York pizza (25 miles, "coffee") and a second Manchester café (5 miles), both paid.
select pg_temp.be('02');
set local role authenticated;
create temp table o2 as select public.create_sponsor_order('e9a3a000-0000-0000-0000-000000000002', 25, 1, '{coffee}', 'apple') as j;
reset role;
select public.fulfil_sponsor_order((select (j ->> 'order_id')::uuid from o2), 'apple:1001', null, 1);
select pg_temp.be('03');
set local role authenticated;
create temp table o3 as select public.create_sponsor_order('e9a3a000-0000-0000-0000-000000000003', 5, 1, '{tea}', 'google') as j;
reset role;
select public.fulfil_sponsor_order((select (j ->> 'order_id')::uuid from o3), 'google:2002', null, 3);
select ok((select ends_at - starts_at = interval '21 days' from public.sponsored_search
            where order_id = (select (j ->> 'order_id')::uuid from o3)),
  'Bought in the app: the spot runs for the weeks the store charged for (3 here)');

-- 3. Only people inside the area see it ------------------------------------------------
select pg_temp.be('05');
set local role authenticated;
create temp table m_coffee as select * from public.get_sponsored_results('coffee');
reset role;
select ok(exists (select 1 from m_coffee where venue_id = 'e9a3a000-0000-0000-0000-000000000001'),
  'Control: someone searching "coffee" right by the café sees it');
select ok(not exists (select 1 from m_coffee where venue_id = 'e9a3a000-0000-0000-0000-000000000002'),
  'A New York place never reaches someone in Manchester');

select pg_temp.be('06');
set local role authenticated;
select ok(not exists (select 1 from public.get_sponsored_results('coffee')
                      where venue_id = 'e9a3a000-0000-0000-0000-000000000001'),
  'Someone ~5 miles away is outside the café''s 1-mile area, so doesn''t see it');
select ok(exists (select 1 from public.get_sponsored_results('tea')
                  where venue_id = 'e9a3a000-0000-0000-0000-000000000003'),
  'Control: the same person is inside the second café''s 5-mile area, so sees that one');
reset role;

-- 4. Browsing: at most one, and they take turns ----------------------------------------
select pg_temp.be('05');
set local role authenticated;
create temp table b1 as select * from public.get_sponsored_results('');
create temp table b2 as select * from public.get_sponsored_results('');
reset role;
select is((select count(*) from b1), 1::bigint, 'Browsing the map shows one sponsored spot at a time');
select ok((select venue_id from b1) <> (select venue_id from b2),
  'Two businesses near you take turns while browsing');

-- 5. A business sees its own, and only its own ------------------------------------------
select pg_temp.be('01');
set local role authenticated;
select is(jsonb_array_length(public.get_my_sponsorships()), 1, 'A business sees its own spot and how it''s doing');
select is((select count(*) from public.sponsor_orders), 1::bigint, 'and only its own orders');
reset role;

select ok(not has_function_privilege('anon', 'public.create_sponsor_order(uuid, integer, integer, text[], text)', 'execute'),
  'Signed-out visitors cannot start an order');

select * from finish();
rollback;
