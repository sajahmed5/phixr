-- Rollback for 20261203130000_handle_login.
-- Username sign-in stops working on the server (the handle-login function then answers
-- "failed"); email sign-in is untouched. Undeploy the handle-login function too.

drop function if exists public.record_handle_login_attempt(text, text, text);
drop function if exists public.handle_login_allowed(text, text, text);
drop function if exists public.email_for_handle(text);
drop table if exists public.handle_login_attempts;
