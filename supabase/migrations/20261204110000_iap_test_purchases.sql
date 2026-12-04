-- iPhone purchases are now checked from Apple's signed purchase record (iap-validate +
-- _shared/apple-jws.ts). Test purchases - TestFlight's sandbox and Google's licence
-- testers - cost nothing, so they only count while this setting is 1. It's 1 now so Saj
-- can test boosts and map spots; set it to 0 before public launch (docs/launch-readiness.md),
-- otherwise anyone on TestFlight could get boosts and sponsored spots for free.
-- Read by the server only (not visible to the app).

insert into public.platform_settings (key, value, description, client_visible) values
  ('iap_allow_test_purchases', '1'::jsonb,
   'In-app purchases: 1 = test purchases (TestFlight sandbox, Google licence testers) count; 0 = refused. Set 0 at launch.',
   false)
on conflict (key) do nothing;
