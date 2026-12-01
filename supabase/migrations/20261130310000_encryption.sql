-- ============================================================================
-- 20261130310000_encryption
--
-- Dates of birth, search spots, message text and waitlist emails are stored
-- encrypted (Saj, 30 November 2026). The key is in Vault, which keeps it encrypted
-- with a key held outside the database, so a copy of the data can't be read. The
-- database's own functions decrypt only for the people allowed to see something.
--
-- KEEP A COPY OF THE KEY: Supabase dashboard -> Vault -> pii_key. Without it this
-- data can't be recovered in another project.
-- ============================================================================
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'pii_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'pii_key',
      'Encrypts personal information. Losing it loses the data.');
  end if;
end $$;

create function public._pii_key()
returns text language sql stable security definer set search_path to ''
as $$ select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'pii_key'; $$;

create function public._enc(_plain text)
returns bytea language plpgsql volatile security definer set search_path to ''
as $$
declare _k text;
begin
  if _plain is null then return null; end if;
  _k := public._pii_key();
  if coalesce(_k, '') = '' then raise exception 'encryption key missing'; end if;
  return extensions.pgp_sym_encrypt(_plain, _k, 'cipher-algo=aes256, s2k-mode=1, compress-algo=0');
end $$;

create function public._dec(_cipher bytea)
returns text language plpgsql stable security definer cost 1000 set search_path to ''
as $$
begin
  if _cipher is null then return null; end if;
  return extensions.pgp_sym_decrypt(_cipher, public._pii_key());
end $$;

create function public._search_point(_centre bytea, _actual bytea)
returns extensions.geography language sql stable security definer cost 1000 set search_path to ''
as $$ select extensions.st_geogfromtext(coalesce(public._dec(_centre), public._dec(_actual))); $$;

create function public._age_group(_dob date)
returns text language sql stable set search_path to ''
as $$
  select case when y is null then null when y < 18 then 'under18' when y < 25 then '18-24' when y < 35 then '25-34'
              when y < 45 then '35-44' when y < 55 then '45-54' else '55+' end
  from (select extract(year from age((now() at time zone 'Europe/London')::date, _dob)) as y) a;
$$;
revoke all on function public._pii_key(), public._enc(text), public._dec(bytea), public._search_point(bytea, bytea),
  public._age_group(date) from public, anon, authenticated, service_role;

-- A pg_temp.patch from an earlier migration may survive when migrations run in
-- one session (the Supabase CLI does); drop it so this create cannot collide.
drop function if exists pg_temp.patch(regprocedure, text, text);
drop function if exists pg_temp.patch(regprocedure, text, text, integer);
create function pg_temp.patch(_fn regprocedure, _was text, _now text, _n integer default 1) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn);
begin
  if (length(_def) - length(replace(_def, _was, ''))) / length(_was) <> _n then
    raise exception 'patch %: expected % of "%"', _fn, _n, _was;
  end if;
  execute replace(_def, _was, _now);
end $$;
-- ---------------------------------------------------------------------------
-- 1. Profiles
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column date_of_birth_enc bytea,
  add column age_group text,
  add column search_location_enc bytea,
  add column search_center_enc bytea,
  alter column date_of_birth drop not null;

-- The old columns are only a way in: whatever is written there is encrypted and cleared.
create or replace function public.tg_profiles_age_band()
returns trigger language plpgsql security definer set search_path to ''
as $$
declare _years integer;
begin
  if new.date_of_birth is not null then
    _years := extract(year from age(new.date_of_birth))::integer;
    if _years < 13 then
      raise exception 'Account holders must be at least 13 years old' using errcode = 'check_violation';
    end if;
    new.age_band := case when _years < 18 then 'minor' else 'adult' end;
    new.age_group := public._age_group(new.date_of_birth);
    new.date_of_birth_enc := public._enc(new.date_of_birth::text);
    new.date_of_birth := null;
  elsif new.date_of_birth_enc is null then
    raise exception 'Date of birth is missing' using errcode = 'not_null_violation';
  end if;
  if new.search_location is not null then
    new.search_location_enc := public._enc(extensions.st_astext(new.search_location));
    new.search_location := null;
  end if;
  if new.search_center_location is not null then
    new.search_center_enc := public._enc(extensions.st_astext(new.search_center_location));
    new.search_center_location := null;
  end if;
  return new;
end;
$$;

-- Runs straight after the one above (by name), which has set the age group.
create or replace function public.tg_profiles_teen_privacy()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if new.age_band = 'minor' then
    new.is_private := true;
    new.require_follow_approval := true;
  end if;
  return new;
end;
$$;

-- Birthdays: once a night, since the date itself isn't readable any more.
create function public.refresh_age_groups()
returns integer language plpgsql security definer set search_path to ''
as $$
declare _n integer;
begin
  with a as materialized (
    select p.id, public._age_group(public._dec(p.date_of_birth_enc)::date) as g
    from public.profiles p where p.date_of_birth_enc is not null)
  update public.profiles p
     set age_group = a.g, age_band = case when a.g = 'under18' then 'minor' else 'adult' end
    from a where a.id = p.id and p.age_group is distinct from a.g;
  get diagnostics _n = row_count;
  return _n;
end;
$$;
revoke all on function public.refresh_age_groups() from public, anon, authenticated;
grant execute on function public.refresh_age_groups() to service_role;
select cron.schedule('age-groups', '10 0 * * *', 'select public.refresh_age_groups()');

-- Sign-up keeps the date in the account's details until the profile exists, then it goes.
create function public.tg_profile_forget_signup_dob()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  update auth.users set raw_user_meta_data = raw_user_meta_data - 'date_of_birth'
   where id = new.id and raw_user_meta_data ? 'date_of_birth';
  return null;
end;
$$;
revoke all on function public.tg_profile_forget_signup_dob() from public, anon, authenticated;
create trigger profiles_forget_signup_dob after insert on public.profiles
  for each row execute function public.tg_profile_forget_signup_dob();

-- Everyone already here.
update public.profiles set date_of_birth = date_of_birth;
update auth.users u set raw_user_meta_data = raw_user_meta_data - 'date_of_birth'
 where raw_user_meta_data ? 'date_of_birth' and exists (select 1 from public.profiles p where p.id = u.id);
alter table public.profiles add constraint profiles_private_encrypted
  check (date_of_birth is null and search_location is null and search_center_location is null);

-- Readers.
select pg_temp.patch('public.reset_search_center()',
  'search_center_location = null, search_center_label = null', 'search_center_enc = null, search_center_label = null');
select pg_temp.patch('public.get_search_settings()', '(search_location is not null)', '(search_location_enc is not null)');
select pg_temp.patch('public.get_my_search_centre()',
  'coalesce(pr.search_center_location, pr.search_location)', 'public._search_point(pr.search_center_enc, pr.search_location_enc)');
do $$
declare f record; _def text; _new text;
begin
  for f in select p.oid::regprocedure as fn from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname in
             ('get_map_pins', 'get_map_pins_in_view', 'get_map_venues', 'get_sponsored_results', 'search_posts_local') loop
    _def := pg_get_functiondef(f.fn);
    _new := replace(replace(_def,
      'coalesce(pr.search_center_location, pr.search_location)', 'public._search_point(pr.search_center_enc, pr.search_location_enc)'),
      'coalesce(search_center_location, search_location)', 'public._search_point(search_center_enc, search_location_enc)');
    if _new = _def then raise exception 'no search spot in %', f.fn; end if;
    execute _new;
  end loop;
  -- Age groups, instead of working them out from the date each time.
  for f in select p.oid::regprocedure as fn from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname in ('get_deck', 'eligible_ads', 'estimate_boost_reach') loop
    _def := pg_get_functiondef(f.fn);
    _new := regexp_replace(_def, 'case\s+?when pr\.date_of_birth is null then null.*?else ''55\+''\s+?end as band', 'pr.age_group as band');
    if _new = _def then raise exception 'no age in %', f.fn; end if;
    execute _new;
  end loop;
  for f in select p.oid::regprocedure as fn from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname = 'get_ad_report' loop
    _def := pg_get_functiondef(f.fn);
    _new := regexp_replace(_def, 'case\s+?when extract\(year from age\(\(now\(\) at time zone ''Europe/London''\)::date, pr\.date_of_birth\)\) < 25.*?else ''55\+''\s+?end as band', 'pr.age_group as band');
    _new := replace(_new, 'and pr.date_of_birth is not null', 'and pr.age_group is not null');
    if _new = _def then raise exception 'no age in %', f.fn; end if;
    execute _new;
  end loop;
  for f in select p.oid::regprocedure as fn from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname = '_post_insights' loop
    _def := pg_get_functiondef(f.fn);
    _new := regexp_replace(_def, 'case\s+?when pr\.age_band = ''minor'' then ''under18''.*?else ''55\+''\s+?end as band', 'coalesce(pr.age_group, ''Other'') as band');
    _new := regexp_replace(_new, 'cross join lateral \(\s+?select extract\(year from.*?as age_y\s+?\) a', '');
    if _new = _def or _new ~ 'age_y' then raise exception 'no age in %', f.fn; end if;
    execute _new;
  end loop;
end $$;
select pg_temp.patch('public.get_deck(integer, uuid[])',
  'extensions.st_y(pr.search_location::extensions.geometry)', 'extensions.st_y(public._search_point(null, pr.search_location_enc)::extensions.geometry)');
select pg_temp.patch('public.get_deck(integer, uuid[])',
  'extensions.st_x(pr.search_location::extensions.geometry)', 'extensions.st_x(public._search_point(null, pr.search_location_enc)::extensions.geometry)');
select pg_temp.patch('public.get_deck(integer, uuid[])', 'and pr.search_location is not null', 'and pr.search_location_enc is not null');
-- Points can go negative after an undo, and one such account stopped Home for everyone.
select pg_temp.patch('public.get_deck(integer, uuid[])', 'ln(2 + coalesce(pr.points_balance, 0))', 'ln(2 + greatest(coalesce(pr.points_balance, 0), 0))');

select pg_temp.patch('public.export_my_data()', 'select to_jsonb(p) from public.profiles p where p.id = auth.uid()',
  'select to_jsonb(p) - ''date_of_birth_enc'' - ''search_location_enc'' - ''search_center_enc'' || jsonb_build_object(
       ''date_of_birth'', public._dec(p.date_of_birth_enc), ''search_location'', public._dec(p.search_location_enc),
       ''search_center_location'', public._dec(p.search_center_enc))
     from public.profiles p where p.id = auth.uid()');
create or replace function public.get_my_profile()
returns public.profiles language plpgsql stable security definer set search_path to ''
as $$
declare _p public.profiles;
begin
  select * into _p from public.profiles where id = auth.uid();
  _p.date_of_birth_enc := null;
  _p.search_location_enc := null;
  _p.search_center_enc := null;
  return _p;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Messages
-- ---------------------------------------------------------------------------
alter table public.messages add column body_enc bytea;
alter table public.messages drop constraint messages_not_empty;
create function public.tg_messages_encrypt()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if new.body is not null then
    new.body_enc := public._enc(new.body);
    new.body := null;
  elsif new.deleted_at is not null then
    new.body_enc := null;
  end if;
  return new;
end;
$$;
revoke all on function public.tg_messages_encrypt() from public, anon, authenticated;
create trigger aa_messages_encrypt before insert or update on public.messages
  for each row execute function public.tg_messages_encrypt();
update public.messages set body = body where body is not null;
alter table public.messages
  add constraint messages_encrypted check (body is null),
  add constraint messages_not_empty check (deleted_at is not null or body_enc is not null or media_url is not null or shared_post_id is not null);
revoke all on public.messages from anon;
revoke insert, update, delete, truncate on public.messages from authenticated;

select pg_temp.patch('public.get_messages(uuid, integer, timestamp with time zone)',
  'then null else msg.body end', 'then null else public._dec(msg.body_enc) end');
select pg_temp.patch('public.get_messages(uuid, integer, timestamp with time zone)',
  'then null else rm.body end', 'then null else public._dec(rm.body_enc) end');
do $$
declare _def text := pg_get_functiondef('public.get_conversations()'::regprocedure); _new text;
begin
  -- Both at once: neither half is valid alone.
  _new := replace(replace(_def, 'msg.conversation_id, msg.body, msg.media_url', 'msg.conversation_id, msg.body_enc, msg.media_url'),
    'else lm.body end', 'else public._dec(lm.body_enc) end');
  if _new not like '%msg.body_enc%' or _new not like '%_dec(lm.body_enc)%' then raise exception 'get_conversations is not as expected'; end if;
  execute _new;
end $$;
select pg_temp.patch('public.get_business_conversations(uuid)',
  'select msg.body from public.messages msg', 'select public._dec(msg.body_enc) from public.messages msg');
select pg_temp.patch('public.tg_quiet_auto_reply()', 'if new.auto or new.body is null then', 'if new.auto or new.body_enc is null then');

-- ---------------------------------------------------------------------------
-- 3. Waitlist (empty today). A keyed fingerprint spots repeats without the email.
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from public.waitlist) then raise exception 'waitlist is not empty'; end if;
end $$;
alter table public.waitlist drop column email;
alter table public.waitlist add column email_enc bytea not null, add column email_hash text not null;
create unique index waitlist_email_hash_key on public.waitlist (email_hash);
select pg_temp.patch('public.join_waitlist(text, text)', 'insert into public.waitlist (email, source)
  values (_clean,', 'insert into public.waitlist (email_enc, email_hash, source)
  values (public._enc(_clean), encode(extensions.hmac(_clean, public._pii_key(), ''sha256''), ''hex''),');
select pg_temp.patch('public.join_waitlist(text, text)', 'on conflict ((lower(email))) do nothing', 'on conflict (email_hash) do nothing');

-- ---------------------------------------------------------------------------
-- 4. Proof files: each has its own key, made here and kept encrypted. The app
--    encrypts before sending, so the stored file can't be opened without it.
-- ---------------------------------------------------------------------------
alter table public.proof_files add column key_enc bytea;
do $$
declare _def text := pg_get_functiondef('public.begin_proof(text, uuid, text, text, double precision, double precision)'::regprocedure);
begin
  _def := replace(_def, '_lon double precision DEFAULT NULL::double precision)', '_lon double precision DEFAULT NULL::double precision, _encrypt boolean DEFAULT false)');
  _def := replace(_def, '_path text;', E'_path text;\n  _key text := case when _encrypt then encode(extensions.gen_random_bytes(32), ''hex'') end;');
  _def := replace(_def, 'path, numbers, start_m)', 'path, numbers, key_enc, start_m)');
  _def := replace(_def, '_path, _nums,', '_path, _nums, public._enc(_key),');
  _def := replace(_def, '''numbers'', _nums)', '''numbers'', _nums, ''key'', _key)');
  drop function public.begin_proof(text, uuid, text, text, double precision, double precision);
  execute _def;
end $$;
revoke all on function public.begin_proof(text, uuid, text, text, double precision, double precision, boolean) from public, anon;
grant execute on function public.begin_proof(text, uuid, text, text, double precision, double precision, boolean) to authenticated, service_role;

create function public.get_proof_key(_id uuid)
returns text language sql stable security definer set search_path to ''
as $$ select public._dec(f.key_enc) from public.proof_files f where f.id = _id; $$;
revoke all on function public.get_proof_key(uuid) from public, anon, authenticated;
grant execute on function public.get_proof_key(uuid) to service_role;

-- Nothing may still read the old columns.
do $$
declare _left text;
begin
  select string_agg(p.proname, ', ') into _left from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.prosrc ~ '(pr|p)\.date_of_birth\y|(pr|p)\.search_location\y|(pr|p)\.search_center_location\y|(msg|lm|rm)\.body\y|coalesce\(search_center_location';
  if _left is not null then raise exception 'still reading plain columns: %', _left; end if;
end $$;
