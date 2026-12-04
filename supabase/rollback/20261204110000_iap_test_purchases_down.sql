-- Rollback for 20261204110000_iap_test_purchases.
-- With the setting gone, iap-validate refuses every test purchase (it fails closed).

delete from public.platform_settings where key = 'iap_allow_test_purchases';
