-- Rollback for 20261201180000_country.
-- People's countries, what staff found on registers and "I'm here now" records are lost.
-- Country goes from the app too: run this only with an app version that doesn't ask for it.
-- Companies registered outside the UK keep their number, so the old rule on numbers comes
-- back NOT VALID (it applies to new and changed rows).

-- The text patches, the other way round.
do $$
declare _def text; _new text;
begin
  _def := pg_get_functiondef('public.get_my_business_places()'::regprocedure);
  _new := replace(_def, ',
      ''here_at'', (select x.at from public.place_presence x where x.user_id = bv.business_id and x.subject = ''claim'' and x.subject_id = v.id)', '');
  _new := replace(_new, ',
      ''here_at'', (select x.at from public.place_presence x where x.user_id = bp.business_id and x.subject = ''place'' and x.subject_id = bp.id)', '');
  if _new = _def or _new ~ 'place_presence' then raise exception 'get_my_business_places: not undone'; end if;
  execute _new;

  _def := pg_get_functiondef('public.submit_business_application()'::regprocedure);
  _new := replace(_def, '  if _a.country = ''US'' and _a.us_state is null then raise exception ''business_application: missing state''; end if;
', '');
  if _new = _def then raise exception 'submit_business_application: not undone'; end if;
  execute _new;

  _def := pg_get_functiondef('public.save_business_application(jsonb)'::regprocedure);
  _new := replace(_def, '    country         = coalesce(_fields ->> ''country'', country),
    us_state        = case when coalesce(_fields ->> ''country'', country) <> ''US'' then null
                           when _fields ? ''us_state'' then _fields ->> ''us_state'' else us_state end,
', '');
  _new := replace(_new, '  if not exists (select 1 from public.country_rules r
                 where r.code = coalesce(_fields ->> ''country'', _a.country) and char_length(r.code) = 2) then
    raise exception ''business_application: unknown country'';
  end if;
  if _fields ->> ''us_state'' is not null
     and not exists (select 1 from public.country_rules r where r.code = ''US-'' || (_fields ->> ''us_state'')) then
    raise exception ''business_application: unknown state'';
  end if;

', '');
  if _new = _def or _new ~ 'country' then raise exception 'save_business_application: not undone'; end if;
  execute _new;

  _def := pg_get_functiondef('public.export_my_data()'::regprocedure);
  _new := replace(_def, '''country_changes'', (select coalesce(jsonb_agg(jsonb_build_object(''country'', c.country, ''state'', c.us_state, ''at'', c.at)), ''[]'')
      from public.account_country_changes c where c.user_id = auth.uid()),
    ''country_signs'', (select jsonb_build_object(''phone'', k.phone, ''internet'', k.internet, ''location'', k.gps, ''updated'', k.updated_at)
      from public.account_country_checks k where k.user_id = auth.uid()),
    ', '');
  if _new = _def or _new ~ 'country' then raise exception 'export_my_data: not undone'; end if;
  execute _new;
end $$;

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

create or replace function public.tg_profile_forget_signup_dob()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  update auth.users set raw_user_meta_data = raw_user_meta_data - 'date_of_birth'
   where id = new.id and raw_user_meta_data ? 'date_of_birth';
  return null;
end;
$$;

create or replace function public.business_application_json(_a public.business_applications)
returns jsonb
language sql
stable
set search_path to ''
as $$
  select jsonb_build_object(
    'status', _a.status, 'trading_name', _a.trading_name, 'registered_name', _a.registered_name,
    'business_type', _a.business_type, 'about', _a.about, 'website', _a.website, 'company_number', _a.company_number,
    'cqc_id', _a.cqc_id,
    'works', to_jsonb(_a.works), 'areas', to_jsonb(_a.areas), 'decision_reason', _a.decision_reason,
    'submitted_at', _a.submitted_at, 'decided_at', _a.decided_at);
$$;

drop function public.confirm_at_place(text, uuid, double precision, double precision);
drop function public.record_register_check(uuid, uuid, text, text);
drop function public.keep_my_country(text);
drop function public.set_my_country(text, text, text);
drop function public.note_my_country(text, text);
drop function public.country_check(text, text);
drop function public._min_age(text, text);
drop function public._seen_country();

drop table public.place_presence;
drop table public.business_register_checks;
drop table public.account_country_changes;
drop table public.account_country_checks;

alter table public.business_applications
  drop constraint business_applications_us_state_country,
  drop constraint business_applications_company_number_check,
  drop column us_state,
  drop column country,
  add constraint business_applications_company_number_check
    check (company_number = '' or company_number ~ '^[A-Z0-9]{6,10}$') not valid;

alter table public.profiles
  drop constraint profiles_us_state_country,
  drop column us_state,
  drop column country;

drop table public.country_rules;
