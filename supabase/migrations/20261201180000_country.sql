-- Where people live and where companies are registered (Saj, 1 December 2026).
--
-- Some rules depend on the country, starting with the lowest age. They're rows here, so
-- changing one is a single update, no app release:
--   update public.country_rules set min_age = 16 where code = 'FR';
-- A US state can have its own ('US-FL'). The country is private: own-only, like the date
-- of birth. What the phone and the internet connection say is kept beside it for staff.
-- Only countries are kept, never a position.

create table public.country_rules (
  code    text primary key check (code ~ '^[A-Z]{2}(-[A-Z]{2})?$'),
  name    text not null,
  min_age smallint not null default 13 check (min_age between 13 and 18),
  note    text not null default ''
);
alter table public.country_rules enable row level security;
revoke all on public.country_rules from public, anon, authenticated;
grant select, update on public.country_rules to service_role;

insert into public.country_rules (code, name) values
  ('AF', 'Afghanistan'), ('AX', 'Åland Islands'), ('AL', 'Albania'), ('DZ', 'Algeria'), ('AS', 'American Samoa'),
  ('AD', 'Andorra'), ('AO', 'Angola'), ('AI', 'Anguilla'), ('AG', 'Antigua & Barbuda'), ('AR', 'Argentina'),
  ('AM', 'Armenia'), ('AW', 'Aruba'), ('AU', 'Australia'), ('AT', 'Austria'), ('AZ', 'Azerbaijan'), ('BS', 'Bahamas'),
  ('BH', 'Bahrain'), ('BD', 'Bangladesh'), ('BB', 'Barbados'), ('BY', 'Belarus'), ('BE', 'Belgium'), ('BZ', 'Belize'),
  ('BJ', 'Benin'), ('BM', 'Bermuda'), ('BT', 'Bhutan'), ('BO', 'Bolivia'), ('BA', 'Bosnia & Herzegovina'),
  ('BW', 'Botswana'), ('BR', 'Brazil'), ('IO', 'British Indian Ocean Territory'), ('VG', 'British Virgin Islands'),
  ('BN', 'Brunei'), ('BG', 'Bulgaria'), ('BF', 'Burkina Faso'), ('BI', 'Burundi'), ('KH', 'Cambodia'),
  ('CM', 'Cameroon'), ('CA', 'Canada'), ('CV', 'Cape Verde'), ('BQ', 'Caribbean Netherlands'),
  ('KY', 'Cayman Islands'), ('CF', 'Central African Republic'), ('TD', 'Chad'), ('CL', 'Chile'), ('CN', 'China'),
  ('CX', 'Christmas Island'), ('CC', 'Cocos (Keeling) Islands'), ('CO', 'Colombia'), ('KM', 'Comoros'),
  ('CD', 'Congo (Democratic Republic)'), ('CG', 'Congo (Republic)'), ('CK', 'Cook Islands'), ('CR', 'Costa Rica'),
  ('HR', 'Croatia'), ('CU', 'Cuba'), ('CW', 'Curaçao'), ('CY', 'Cyprus'), ('CZ', 'Czechia'), ('CI', 'Côte d’Ivoire'),
  ('DK', 'Denmark'), ('DJ', 'Djibouti'), ('DM', 'Dominica'), ('DO', 'Dominican Republic'), ('EC', 'Ecuador'),
  ('EG', 'Egypt'), ('SV', 'El Salvador'), ('GQ', 'Equatorial Guinea'), ('ER', 'Eritrea'), ('EE', 'Estonia'),
  ('SZ', 'Eswatini'), ('ET', 'Ethiopia'), ('FK', 'Falkland Islands'), ('FO', 'Faroe Islands'), ('FJ', 'Fiji'),
  ('FI', 'Finland'), ('FR', 'France'), ('GF', 'French Guiana'), ('PF', 'French Polynesia'), ('GA', 'Gabon'),
  ('GM', 'Gambia'), ('GE', 'Georgia'), ('DE', 'Germany'), ('GH', 'Ghana'), ('GI', 'Gibraltar'), ('GR', 'Greece'),
  ('GL', 'Greenland'), ('GD', 'Grenada'), ('GP', 'Guadeloupe'), ('GU', 'Guam'), ('GT', 'Guatemala'),
  ('GG', 'Guernsey'), ('GN', 'Guinea'), ('GW', 'Guinea-Bissau'), ('GY', 'Guyana'), ('HT', 'Haiti'), ('HN', 'Honduras'),
  ('HK', 'Hong Kong'), ('HU', 'Hungary'), ('IS', 'Iceland'), ('IN', 'India'), ('ID', 'Indonesia'), ('IR', 'Iran'),
  ('IQ', 'Iraq'), ('IE', 'Ireland'), ('IM', 'Isle of Man'), ('IL', 'Israel'), ('IT', 'Italy'), ('JM', 'Jamaica'),
  ('JP', 'Japan'), ('JE', 'Jersey'), ('JO', 'Jordan'), ('KZ', 'Kazakhstan'), ('KE', 'Kenya'), ('KI', 'Kiribati'),
  ('XK', 'Kosovo'), ('KW', 'Kuwait'), ('KG', 'Kyrgyzstan'), ('LA', 'Laos'), ('LV', 'Latvia'), ('LB', 'Lebanon'),
  ('LS', 'Lesotho'), ('LR', 'Liberia'), ('LY', 'Libya'), ('LI', 'Liechtenstein'), ('LT', 'Lithuania'),
  ('LU', 'Luxembourg'), ('MO', 'Macao'), ('MG', 'Madagascar'), ('MW', 'Malawi'), ('MY', 'Malaysia'),
  ('MV', 'Maldives'), ('ML', 'Mali'), ('MT', 'Malta'), ('MH', 'Marshall Islands'), ('MQ', 'Martinique'),
  ('MR', 'Mauritania'), ('MU', 'Mauritius'), ('YT', 'Mayotte'), ('MX', 'Mexico'), ('FM', 'Micronesia'),
  ('MD', 'Moldova'), ('MC', 'Monaco'), ('MN', 'Mongolia'), ('ME', 'Montenegro'), ('MS', 'Montserrat'),
  ('MA', 'Morocco'), ('MZ', 'Mozambique'), ('MM', 'Myanmar'), ('NA', 'Namibia'), ('NR', 'Nauru'), ('NP', 'Nepal'),
  ('NL', 'Netherlands'), ('NC', 'New Caledonia'), ('NZ', 'New Zealand'), ('NI', 'Nicaragua'), ('NE', 'Niger'),
  ('NG', 'Nigeria'), ('NU', 'Niue'), ('NF', 'Norfolk Island'), ('KP', 'North Korea'), ('MK', 'North Macedonia'),
  ('MP', 'Northern Mariana Islands'), ('NO', 'Norway'), ('OM', 'Oman'), ('PK', 'Pakistan'), ('PW', 'Palau'),
  ('PS', 'Palestine'), ('PA', 'Panama'), ('PG', 'Papua New Guinea'), ('PY', 'Paraguay'), ('PE', 'Peru'),
  ('PH', 'Philippines'), ('PN', 'Pitcairn Islands'), ('PL', 'Poland'), ('PT', 'Portugal'), ('PR', 'Puerto Rico'),
  ('QA', 'Qatar'), ('RO', 'Romania'), ('RU', 'Russia'), ('RW', 'Rwanda'), ('RE', 'Réunion'), ('WS', 'Samoa'),
  ('SM', 'San Marino'), ('SA', 'Saudi Arabia'), ('SN', 'Senegal'), ('RS', 'Serbia'), ('SC', 'Seychelles'),
  ('SL', 'Sierra Leone'), ('SG', 'Singapore'), ('SX', 'Sint Maarten'), ('SK', 'Slovakia'), ('SI', 'Slovenia'),
  ('SB', 'Solomon Islands'), ('SO', 'Somalia'), ('ZA', 'South Africa'),
  ('GS', 'South Georgia & South Sandwich Islands'), ('KR', 'South Korea'), ('SS', 'South Sudan'), ('ES', 'Spain'),
  ('LK', 'Sri Lanka'), ('BL', 'St Barthélemy'), ('SH', 'St Helena'), ('KN', 'St Kitts & Nevis'), ('LC', 'St Lucia'),
  ('MF', 'St Martin'), ('PM', 'St Pierre & Miquelon'), ('VC', 'St Vincent & the Grenadines'), ('SD', 'Sudan'),
  ('SR', 'Suriname'), ('SJ', 'Svalbard & Jan Mayen'), ('SE', 'Sweden'), ('CH', 'Switzerland'), ('SY', 'Syria'),
  ('ST', 'São Tomé & Príncipe'), ('TW', 'Taiwan'), ('TJ', 'Tajikistan'), ('TZ', 'Tanzania'), ('TH', 'Thailand'),
  ('TL', 'Timor-Leste'), ('TG', 'Togo'), ('TK', 'Tokelau'), ('TO', 'Tonga'), ('TT', 'Trinidad & Tobago'),
  ('TN', 'Tunisia'), ('TR', 'Turkey'), ('TM', 'Turkmenistan'), ('TC', 'Turks & Caicos Islands'), ('TV', 'Tuvalu'),
  ('VI', 'US Virgin Islands'), ('UG', 'Uganda'), ('UA', 'Ukraine'), ('AE', 'United Arab Emirates'),
  ('GB', 'United Kingdom'), ('US', 'United States'), ('UY', 'Uruguay'), ('UZ', 'Uzbekistan'), ('VU', 'Vanuatu'),
  ('VA', 'Vatican City'), ('VE', 'Venezuela'), ('VN', 'Vietnam'), ('WF', 'Wallis & Futuna'), ('EH', 'Western Sahara'),
  ('YE', 'Yemen'), ('ZM', 'Zambia'), ('ZW', 'Zimbabwe');
insert into public.country_rules (code, name) values
  ('US-AL', 'Alabama'), ('US-AK', 'Alaska'), ('US-AZ', 'Arizona'), ('US-AR', 'Arkansas'), ('US-CA', 'California'),
  ('US-CO', 'Colorado'), ('US-CT', 'Connecticut'), ('US-DE', 'Delaware'), ('US-DC', 'District of Columbia'),
  ('US-FL', 'Florida'), ('US-GA', 'Georgia'), ('US-HI', 'Hawaii'), ('US-ID', 'Idaho'), ('US-IL', 'Illinois'),
  ('US-IN', 'Indiana'), ('US-IA', 'Iowa'), ('US-KS', 'Kansas'), ('US-KY', 'Kentucky'), ('US-LA', 'Louisiana'),
  ('US-ME', 'Maine'), ('US-MD', 'Maryland'), ('US-MA', 'Massachusetts'), ('US-MI', 'Michigan'), ('US-MN', 'Minnesota'),
  ('US-MS', 'Mississippi'), ('US-MO', 'Missouri'), ('US-MT', 'Montana'), ('US-NE', 'Nebraska'), ('US-NV', 'Nevada'),
  ('US-NH', 'New Hampshire'), ('US-NJ', 'New Jersey'), ('US-NM', 'New Mexico'), ('US-NY', 'New York'),
  ('US-NC', 'North Carolina'), ('US-ND', 'North Dakota'), ('US-OH', 'Ohio'), ('US-OK', 'Oklahoma'),
  ('US-OR', 'Oregon'), ('US-PA', 'Pennsylvania'), ('US-RI', 'Rhode Island'), ('US-SC', 'South Carolina'),
  ('US-SD', 'South Dakota'), ('US-TN', 'Tennessee'), ('US-TX', 'Texas'), ('US-UT', 'Utah'), ('US-VT', 'Vermont'),
  ('US-VA', 'Virginia'), ('US-WA', 'Washington'), ('US-WV', 'West Virginia'), ('US-WI', 'Wisconsin'),
  ('US-WY', 'Wyoming');
-- For a lawyer to confirm before relying on them.
update public.country_rules set min_age = 16, note = 'Social media minimum age' where code in ('AU', 'ID', 'MY');

-- ---------------------------------------------------------------------------
-- 1. People
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column country  text references public.country_rules (code) check (country ~ '^[A-Z]{2}$'),
  add column us_state text check (us_state ~ '^[A-Z]{2}$');
alter table public.profiles add constraint profiles_us_state_country check (us_state is null or country = 'US');
-- Set when the account is made; after that only through set_my_country.
grant insert (country, us_state) on public.profiles to authenticated;

-- The country of the internet connection this request came over, if we were told.
create function public._seen_country()
returns text language plpgsql stable set search_path to ''
as $$
declare _c text;
begin
  _c := upper(nullif(current_setting('request.headers', true), '')::jsonb ->> 'cf-ipcountry');
  return (select r.code from public.country_rules r where r.code = _c and char_length(_c) = 2);
exception when others then
  return null;
end;
$$;

create function public._min_age(_country text, _us_state text default null)
returns integer language sql stable security definer set search_path to ''
as $$
  select greatest(13, coalesce(max(r.min_age), 13))::integer from public.country_rules r
  where r.code = _country or (_country = 'US' and r.code = 'US-' || _us_state);
$$;
revoke all on function public._seen_country(), public._min_age(text, text) from public, anon, authenticated;

-- Before there's an account: the lowest age, and where they seem to be. If the two countries
-- differ the stricter age holds, or choosing another country would get round it.
create function public.country_check(_country text, _us_state text default null)
returns jsonb language sql stable security definer set search_path to ''
as $$
  select jsonb_build_object('seen', s.c, 'seen_min_age', public._min_age(s.c),
    'min_age', greatest(public._min_age(_country, _us_state), public._min_age(s.c)))
  from (select public._seen_country() as c) s;
$$;
revoke all on function public.country_check(text, text) from public;
grant execute on function public.country_check(text, text) to anon, authenticated;

-- As 20261130310000, plus the country's lowest age when the account is made. A changed date
-- still only has to be 13: people already here aren't put out (Saj, 1 December).
create or replace function public.tg_profiles_age_band()
returns trigger language plpgsql security definer set search_path to ''
as $$
declare _years integer; _min integer := 13;
begin
  if tg_op = 'INSERT' then
    if new.us_state is not null
       and not exists (select 1 from public.country_rules r where r.code = 'US-' || new.us_state) then
      raise exception 'country: unknown state' using errcode = 'check_violation';
    end if;
    _min := greatest(public._min_age(new.country, new.us_state), public._min_age(public._seen_country()));
  end if;
  if new.date_of_birth is not null then
    _years := extract(year from age(new.date_of_birth))::integer;
    if _years < _min then
      raise exception 'Account holders must be at least % years old', _min using errcode = 'check_violation';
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

-- The country goes with the date of birth once the profile has it.
create or replace function public.tg_profile_forget_signup_dob()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  update auth.users set raw_user_meta_data = raw_user_meta_data - 'date_of_birth' - 'country' - 'us_state'
   where id = new.id and raw_user_meta_data ?| array['date_of_birth', 'country', 'us_state'];
  return null;
end;
$$;

create table public.account_country_checks (
  user_id     uuid primary key references public.profiles (id) on delete cascade,
  phone       text references public.country_rules (code),
  internet    text references public.country_rules (code),
  -- Adults who already allow location. Their phone works the country out.
  gps         text references public.country_rules (code),
  gps_since   timestamptz,
  asked       text references public.country_rules (code),
  asked_at    timestamptz,
  updated_at  timestamptz not null default now()
);
create table public.account_country_changes (
  id       bigint generated always as identity primary key,
  user_id  uuid not null references public.profiles (id) on delete cascade,
  country  text not null,
  us_state text,
  how      text not null check (how in ('first', 'asked', 'settings')),
  at       timestamptz not null default now()
);
create index account_country_changes_user on public.account_country_changes (user_id, at);
alter table public.account_country_checks enable row level security;
alter table public.account_country_changes enable row level security;
revoke all on public.account_country_checks, public.account_country_changes from public, anon, authenticated;
grant select on public.account_country_checks, public.account_country_changes to service_role;

-- What the signs say today. Answers with a country to ask about, only when location has
-- said the same other country for a fortnight (a holiday isn't a move) and it's not been
-- asked about.
create function public.note_my_country(_phone text default null, _gps text default null)
returns jsonb language plpgsql security definer set search_path to ''
as $$
declare
  _uid uuid := auth.uid();
  _p   record;
  _k   public.account_country_checks;
  _ok  text;
begin
  select p.country, p.age_band into _p from public.profiles p where p.id = _uid;
  if not found then return jsonb_build_object('ask', null); end if;
  select r.code into _ok from public.country_rules r where r.code = _phone and char_length(_phone) = 2;
  _phone := _ok;
  _ok := null;
  if _p.age_band = 'adult' then
    select r.code into _ok from public.country_rules r where r.code = _gps and char_length(_gps) = 2;
  end if;
  _gps := _ok;
  insert into public.account_country_checks as k (user_id, phone, internet, gps, gps_since)
  values (_uid, _phone, public._seen_country(), _gps, case when _gps is not null then now() end)
  on conflict (user_id) do update set
    phone = coalesce(excluded.phone, k.phone), internet = coalesce(excluded.internet, k.internet),
    gps = coalesce(excluded.gps, k.gps),
    gps_since = case when excluded.gps is null or excluded.gps = k.gps then k.gps_since else now() end,
    updated_at = now()
  returning * into _k;
  return jsonb_build_object('ask', case
    when _p.country is not null and _gps is not null and _k.gps <> _p.country
     and _k.gps_since < now() - interval '14 days' and _k.asked is distinct from _k.gps then _k.gps end);
end;
$$;

-- Choose or change it. Three changes a month, so rules can't be flipped on and off.
create function public.set_my_country(_country text, _us_state text default null, _how text default 'settings')
returns void language plpgsql security definer set search_path to ''
as $$
declare
  _uid uuid := auth.uid();
  _was text;
begin
  if _uid is null then raise exception 'country: sign in first'; end if;
  if not exists (select 1 from public.country_rules r where r.code = _country and char_length(_country) = 2) then
    raise exception 'country: unknown country';
  end if;
  _us_state := case when _country = 'US' then nullif(btrim(_us_state), '') end;
  if _country = 'US' and not exists (select 1 from public.country_rules r where r.code = 'US-' || _us_state) then
    raise exception 'country: choose a state';
  end if;
  select p.country into _was from public.profiles p where p.id = _uid for update;
  if not found then raise exception 'country: no profile'; end if;
  if _was is null then
    _how := 'first';
  else
    if coalesce(_how, '') <> 'asked' then _how := 'settings'; end if;
    if exists (select 1 from public.profiles p where p.id = _uid and p.country = _country
               and p.us_state is not distinct from _us_state) then
      return;
    end if;
    if (select count(*) from public.account_country_changes c
        where c.user_id = _uid and c.how <> 'first' and c.at > now() - interval '30 days') >= 3 then
      raise exception 'country: changed too often';
    end if;
  end if;
  update public.profiles set country = _country, us_state = _us_state where id = _uid;
  insert into public.account_country_changes (user_id, country, us_state, how) values (_uid, _country, _us_state, _how);
end;
$$;

-- "Yes, I still live there": don't ask about that country again.
create function public.keep_my_country(_seen text)
returns void language sql security definer set search_path to ''
as $$
  insert into public.account_country_checks as k (user_id, asked, asked_at)
  select p.id, r.code, now() from public.profiles p, public.country_rules r
  where p.id = auth.uid() and r.code = _seen and char_length(_seen) = 2
  on conflict (user_id) do update set asked = excluded.asked, asked_at = now();
$$;
revoke all on function public.note_my_country(text, text), public.set_my_country(text, text, text),
  public.keep_my_country(text) from public, anon;
grant execute on function public.note_my_country(text, text), public.set_my_country(text, text, text),
  public.keep_my_country(text) to authenticated;

-- A person's own copy of their data.
do $$
declare _def text := pg_get_functiondef('public.export_my_data()'::regprocedure); _new text;
begin
  _new := replace(_def, '''exported_at'', now()',
    '''country_changes'', (select coalesce(jsonb_agg(jsonb_build_object(''country'', c.country, ''state'', c.us_state, ''at'', c.at)), ''[]'')
      from public.account_country_changes c where c.user_id = auth.uid()),
    ''country_signs'', (select jsonb_build_object(''phone'', k.phone, ''internet'', k.internet, ''location'', k.gps, ''updated'', k.updated_at)
      from public.account_country_checks k where k.user_id = auth.uid()),
    ''exported_at'', now()');
  if _new = _def then raise exception 'export_my_data: nothing to add to'; end if;
  execute _new;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Companies: where it's registered
-- ---------------------------------------------------------------------------
alter table public.business_applications
  add column country  text not null default 'GB' references public.country_rules (code) check (country ~ '^[A-Z]{2}$'),
  add column us_state text check (us_state ~ '^[A-Z]{2}$'),
  drop constraint business_applications_company_number_check,
  add constraint business_applications_company_number_check check (
    company_number = ''
    or (country = 'GB' and company_number ~ '^[A-Z0-9]{6,10}$')
    or (country <> 'GB' and company_number ~ '^[A-Z0-9][A-Z0-9./-]{1,29}$')),
  add constraint business_applications_us_state_country check (us_state is null or country = 'US');

create or replace function public.business_application_json(_a public.business_applications)
returns jsonb
language sql
stable
set search_path to ''
as $$
  select jsonb_build_object(
    'status', _a.status, 'trading_name', _a.trading_name, 'registered_name', _a.registered_name,
    'business_type', _a.business_type, 'about', _a.about, 'website', _a.website,
    'country', _a.country, 'us_state', _a.us_state, 'company_number', _a.company_number,
    'cqc_id', _a.cqc_id,
    'works', to_jsonb(_a.works), 'areas', to_jsonb(_a.areas), 'decision_reason', _a.decision_reason,
    'submitted_at', _a.submitted_at, 'decided_at', _a.decided_at);
$$;

do $$
declare _def text := pg_get_functiondef('public.save_business_application(jsonb)'::regprocedure); _new text;
begin
  _new := replace(_def, '    company_number  = coalesce(upper(',
    '    country         = coalesce(_fields ->> ''country'', country),
    us_state        = case when coalesce(_fields ->> ''country'', country) <> ''US'' then null
                           when _fields ? ''us_state'' then _fields ->> ''us_state'' else us_state end,
    company_number  = coalesce(upper(');
  if _new = _def then raise exception 'save_business_application: company_number not found'; end if;
  _def := _new;
  _new := replace(_def, '  if jsonb_typeof(_fields -> ''areas'') = ''array'' then',
    '  if not exists (select 1 from public.country_rules r
                 where r.code = coalesce(_fields ->> ''country'', _a.country) and char_length(r.code) = 2) then
    raise exception ''business_application: unknown country'';
  end if;
  if _fields ->> ''us_state'' is not null
     and not exists (select 1 from public.country_rules r where r.code = ''US-'' || (_fields ->> ''us_state'')) then
    raise exception ''business_application: unknown state'';
  end if;

  if jsonb_typeof(_fields -> ''areas'') = ''array'' then');
  if _new = _def then raise exception 'save_business_application: areas not found'; end if;
  execute _new;
  _def := pg_get_functiondef('public.submit_business_application()'::regprocedure);
  _new := replace(_def, '  if cardinality(_a.works) = 0 then',
    '  if _a.country = ''US'' and _a.us_state is null then raise exception ''business_application: missing state''; end if;
  if cardinality(_a.works) = 0 then');
  if _new = _def then raise exception 'submit_business_application: works not found'; end if;
  execute _new;
end $$;

-- What staff found on another country's register. Kept with the number and name it was
-- about, so a later change to either shows up as unchecked.
create table public.business_register_checks (
  id              bigint generated always as identity primary key,
  application_id  uuid not null references public.business_applications (id) on delete cascade,
  country         text not null,
  us_state        text,
  company_number  text not null,
  registered_name text not null,
  result          text not null check (result in ('match', 'name_differs', 'closed', 'not_found')),
  note            text not null default '' check (char_length(note) <= 500),
  checked_by      uuid references auth.users (id) on delete set null,
  at              timestamptz not null default now()
);
create index business_register_checks_app on public.business_register_checks (application_id, at desc);
alter table public.business_register_checks enable row level security;
revoke all on public.business_register_checks from public, anon, authenticated;
grant select on public.business_register_checks to service_role;

create function public.record_register_check(_id uuid, _admin uuid, _result text, _note text default null)
returns void language plpgsql security definer set search_path to ''
as $$
declare _a public.business_applications;
begin
  if not exists (select 1 from public.admin_users u where u.user_id = _admin) then
    raise exception 'decide: not staff';
  end if;
  select * into _a from public.business_applications where id = _id;
  if _a.id is null then raise exception 'decide: not found'; end if;
  if _a.business_id = _admin then raise exception 'decide: your own application'; end if;
  if _a.company_number = '' then raise exception 'decide: no number to check'; end if;
  insert into public.business_register_checks (application_id, country, us_state, company_number, registered_name, result, note, checked_by)
  values (_id, _a.country, _a.us_state, _a.company_number, _a.registered_name, _result, btrim(coalesce(_note, '')), _admin);
  insert into public.admin_audit_log (admin_id, action, target_type, target_id, target_user_id, reason, metadata)
  values (_admin, 'business_register_check', 'business_application', _id, _a.business_id, nullif(btrim(coalesce(_note, '')), ''),
          jsonb_build_object('result', _result, 'country', _a.country, 'company_number', _a.company_number));
end;
$$;
revoke all on function public.record_register_check(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.record_register_check(uuid, uuid, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. "I'm here now": a place being checked, with their phone at the address
-- ---------------------------------------------------------------------------
create table public.place_presence (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  subject    text not null check (subject in ('claim', 'place')),
  subject_id uuid not null,
  tries      integer not null default 1,
  tries_from timestamptz not null default now(),
  at         timestamptz,
  primary key (user_id, subject, subject_id)
);
alter table public.place_presence enable row level security;
revoke all on public.place_presence from public, anon, authenticated;
grant select on public.place_presence to service_role;

-- Within 200 metres counts. Only that it was, and when, is kept. Ten tries a day.
create function public.confirm_at_place(_subject text, _id uuid, _lat double precision, _lon double precision)
returns boolean language plpgsql security definer set search_path to ''
as $$
declare
  _uid uuid := auth.uid();
  _m   integer;
  _n   integer;
begin
  if coalesce(_subject, '') not in ('claim', 'place') or not public._proof_open(_uid, _subject, _id) then
    raise exception 'presence: not open';
  end if;
  insert into public.place_presence as x (user_id, subject, subject_id) values (_uid, _subject, _id)
  on conflict (user_id, subject, subject_id) do update set
    tries = case when x.tries_from < now() - interval '1 day' then 1 else x.tries + 1 end,
    tries_from = case when x.tries_from < now() - interval '1 day' then now() else x.tries_from end
  returning tries into _n;
  if _n > 10 then raise exception 'presence: too many tries'; end if;
  _m := public._proof_distance(_subject, _id, _lat, _lon);
  if _m is null then raise exception 'presence: no position'; end if;
  if _m > 200 then return false; end if;
  update public.place_presence set at = now() where user_id = _uid and subject = _subject and subject_id = _id;
  return true;
end;
$$;
revoke all on function public.confirm_at_place(text, uuid, double precision, double precision) from public, anon;
grant execute on function public.confirm_at_place(text, uuid, double precision, double precision) to authenticated;

do $$
declare _def text := pg_get_functiondef('public.get_my_business_places()'::regprocedure); _new text;
begin
  _new := replace(_def, '''reason'', case when bv.verified then null else bv.review_reason end)',
    '''reason'', case when bv.verified then null else bv.review_reason end,
      ''here_at'', (select x.at from public.place_presence x where x.user_id = bv.business_id and x.subject = ''claim'' and x.subject_id = v.id))');
  if _new = _def then raise exception 'get_my_business_places: claim not found'; end if;
  _def := _new;
  _new := replace(_def, '''status'', bp.status, ''reason'', bp.reason)',
    '''status'', bp.status, ''reason'', bp.reason,
      ''here_at'', (select x.at from public.place_presence x where x.user_id = bp.business_id and x.subject = ''place'' and x.subject_id = bp.id))');
  if _new = _def then raise exception 'get_my_business_places: place not found'; end if;
  execute _new;
end $$;
