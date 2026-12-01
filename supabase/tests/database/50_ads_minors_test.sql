-- Phase 2 security tests: under-18 accounts can never be targeted by ads.
-- Design (ads platform migration): targeting only ever reaches CONSENTING
-- ADULTS. Minors and non-consenting adults get at most broad, unpersonalised
-- ads where nothing about the person is used. Boosts never reach minors at all.
-- The minor fixture here is given a (forcibly corrupted) personalised consent
-- and an age group, to prove the adult gate holds even then.

begin;

create extension if not exists pgtap with schema extensions;

select plan(10);

-- ---------------------------------------------------------------------------
-- Fixtures: Alice advertises; Bob is a consenting adult; Mia is 16.
-- ---------------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000000000', 'a1111111-1111-1111-1111-111111111111',
   'authenticated', 'authenticated', 'ads-test-alice@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'b2222222-2222-2222-2222-222222222222',
   'authenticated', 'authenticated', 'ads-test-bob@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}'),
  ('00000000-0000-0000-0000-000000000000', 'c3333333-3333-3333-3333-333333333333',
   'authenticated', 'authenticated', 'ads-test-mia@test.local', 'x', now(), now(), now(),
   '{"provider":"email"}', '{}');

-- The age-band trigger derives age_band and age_group from the date of birth:
-- Alice and Bob are adults (Bob lands in the 18-24 band), Mia is 16.
insert into public.profiles (id, handle, display_name, date_of_birth, account_type) values
  ('a1111111-1111-1111-1111-111111111111', 'ads_alice', 'Ads Alice', '1990-01-01', 'business'),
  ('b2222222-2222-2222-2222-222222222222', 'ads_bob',   'Ads Bob',   '2003-06-15', 'personal'),
  ('c3333333-3333-3333-3333-333333333333', 'ads_mia',   'Ads Mia',   '2010-01-01', 'personal');

-- Bob: consenting adult in the targeted age band.
update public.profiles set ads_consent = 'personalised'
 where id = 'b2222222-2222-2222-2222-222222222222';
-- Mia: WORST CASE — consent and age group forced in by hand. The adult gate
-- inside the serving function must still keep every targeted ad away from her.
update public.profiles set ads_consent = 'personalised', age_group = '18-24'
 where id = 'c3333333-3333-3333-3333-333333333333';

-- Alice's ad creative and a public post to boost.
insert into public.posts (id, user_id, media_url, thumbnail_url, media_type,
                          caption, visibility, moderation_status) values
  ('d1000000-0000-0000-0000-000000000001', 'a1111111-1111-1111-1111-111111111111',
   'https://cdn.test/ad.jpg', 'https://cdn.test/ad_t.jpg', 'image',
   'buy the thing', 'ad', 'approved'),
  ('d2000000-0000-0000-0000-000000000002', 'a1111111-1111-1111-1111-111111111111',
   'https://cdn.test/pub.jpg', 'https://cdn.test/pub_t.jpg', 'image',
   'our lovely shop', 'public', 'approved'),
  ('d3000000-0000-0000-0000-000000000003', 'a1111111-1111-1111-1111-111111111111',
   'https://cdn.test/ad2.jpg', 'https://cdn.test/ad2_t.jpg', 'image',
   'buy the other thing', 'ad', 'approved');

-- Funded, active account → campaign → one TARGETED ad set (18-24) with one ad.
insert into public.ad_accounts (user_id, business_name)
values ('a1111111-1111-1111-1111-111111111111', 'Alice Ltd');
update public.ad_accounts set status = 'active', balance_pence = 10000
 where user_id = 'a1111111-1111-1111-1111-111111111111';
insert into public.campaigns (id, account_id, name, goal, status)
values ('e1000000-0000-0000-0000-00000000000e',
        'a1111111-1111-1111-1111-111111111111', 'Launch', 'reach', 'active');
insert into public.ad_sets (id, campaign_id, name, budget_daily_pence, age_bands,
                            placements, status)
values ('e2000000-0000-0000-0000-00000000000e', 'e1000000-0000-0000-0000-00000000000e',
        'Targeted 18-24', 1000, '{18-24}', '{deck}', 'active');
insert into public.ads (id, ad_set_id, post_id, cta_label, cta_url, status)
values ('e3000000-0000-0000-0000-00000000000e', 'e2000000-0000-0000-0000-00000000000e',
        'd1000000-0000-0000-0000-000000000001', 'See more', 'https://x.test', 'active');

-- An active broad boost on the public post (boosts must never reach minors).
insert into public.boosts (post_id, owner_id, status, starts_at, ends_at, days,
                           points_cost, provider)
values ('d2000000-0000-0000-0000-000000000002', 'a1111111-1111-1111-1111-111111111111',
        'active', now() - interval '1 minute', now() + interval '1 day', 1, 0, 'points');

-- ---------------------------------------------------------------------------
-- The serving function: targeted ads reach the consenting adult, never Mia.
-- ---------------------------------------------------------------------------
select isnt_empty($$ select 1 from public.eligible_ads('b2222222-2222-2222-2222-222222222222') $$,
  'The targeted ad serves to a consenting adult in the band (control)');
select is_empty($$ select 1 from public.eligible_ads('c3333333-3333-3333-3333-333333333333') $$,
  'NO ad serves to the minor while only targeted ads exist, despite forced consent');

-- Add a BROAD ad set (no age bands, no region, no interests) with its own ad.
insert into public.ad_sets (id, campaign_id, name, budget_daily_pence, placements, status)
values ('e4000000-0000-0000-0000-00000000000e', 'e1000000-0000-0000-0000-00000000000e',
        'Broad', 1000, '{deck}', 'active');
insert into public.ads (id, ad_set_id, post_id, cta_label, cta_url, status)
values ('e5000000-0000-0000-0000-00000000000e', 'e4000000-0000-0000-0000-00000000000e',
        'd3000000-0000-0000-0000-000000000003', 'See more', 'https://x.test', 'active');

select ok((select count(*) >= 1 and bool_and(kind = 'broad')
           from public.eligible_ads('c3333333-3333-3333-3333-333333333333')),
  'The minor receives at most broad, unpersonalised ads (by design)');
select ok((select bool_or(kind <> 'broad')
           from public.eligible_ads('b2222222-2222-2222-2222-222222222222')),
  'The adult still receives the personalised ad (the fixture discriminates)');

-- ---------------------------------------------------------------------------
-- The deck: no boost and no targeted ad ever reaches the minor.
-- ---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"c3333333-3333-3333-3333-333333333333","role":"authenticated"}', true);

select is_empty($$ select 1 from public.get_deck(100, '{}')
                   where is_boosted
                      or ad_id = 'e3000000-0000-0000-0000-00000000000e' $$,
  'The minor''s deck has no boosts and never the targeted ad');

select set_config('request.jwt.claims',
  '{"sub":"b2222222-2222-2222-2222-222222222222","role":"authenticated"}', true);

select isnt_empty($$ select 1 from public.get_deck(100, '{}') where is_boosted $$,
  'The adult''s deck does carry the boost (control)');

-- ---------------------------------------------------------------------------
-- Consent and ad accounts are 18+ at the database layer.
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  '{"sub":"c3333333-3333-3333-3333-333333333333","role":"authenticated"}', true);

select throws_ok($$ select public.set_ads_consent('personalised') $$, 'P0001', null,
  'A minor cannot consent to personalised ads');
select lives_ok($$ select public.set_ads_consent('non_personalised') $$,
  'A minor can still pick non-personalised (control)');

select set_config('request.jwt.claims',
  '{"sub":"b2222222-2222-2222-2222-222222222222","role":"authenticated"}', true);
select lives_ok($$ select public.set_ads_consent('personalised') $$,
  'An adult can consent to personalised ads (control)');

reset role;
select throws_ok($$ insert into public.ad_accounts (user_id, business_name)
                    values ('c3333333-3333-3333-3333-333333333333', 'Kid Ltd') $$, 'P0001', null,
  'A minor can never open an ad account, even server-side');

select * from finish();

rollback;
