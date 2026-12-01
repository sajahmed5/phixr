-- Business applications: what the business does, and what Companies House says about its
-- company number.
--
-- The answer from Companies House is kept by number, written only by the company-lookup
-- function, so nobody can send us their own. Staff see it beside the application.

-- ---------------------------------------------------------------------------
-- 1. What you do: for the team deciding, never public
-- ---------------------------------------------------------------------------
alter table public.business_applications
  add column about text not null default '' check (char_length(about) <= 300);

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

-- Same as 20261130260000, plus about.
create or replace function public.save_business_application(_fields jsonb)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid  uuid := auth.uid();
  _a    public.business_applications;
  _areas text[];
  _works text[];
begin
  if not exists (select 1 from public.profiles p
                 where p.id = _uid and p.account_type = 'business' and p.account_status = 'active') then
    raise exception 'business_application: not a business account';
  end if;

  insert into public.business_applications (business_id) values (_uid) on conflict (business_id) do nothing;
  select * into _a from public.business_applications where business_id = _uid for update;
  if _a.status in ('submitted', 'approved') then
    raise exception 'business_application: can''t be changed while %', _a.status;
  end if;

  if jsonb_typeof(_fields -> 'areas') = 'array' then
    select coalesce(array_agg(x order by o), '{}') into _areas from (
      select distinct on (lower(btrim(v))) btrim(v) as x, ord as o
      from jsonb_array_elements_text(_fields -> 'areas') with ordinality e(v, ord)
      where btrim(v) <> '' order by lower(btrim(v)), ord) d;
    if exists (select 1 from unnest(_areas) u where char_length(u) > 60) then
      raise exception 'business_application: area too long';
    end if;
  end if;
  if jsonb_typeof(_fields -> 'works') = 'array' then
    select coalesce(array_agg(distinct v), '{}') into _works from jsonb_array_elements_text(_fields -> 'works') v;
  end if;

  update public.business_applications set
    trading_name    = coalesce(btrim(_fields ->> 'trading_name'), trading_name),
    registered_name = coalesce(btrim(_fields ->> 'registered_name'), registered_name),
    business_type   = coalesce(btrim(_fields ->> 'business_type'), business_type),
    about           = coalesce(btrim(_fields ->> 'about'), about),
    website         = coalesce(btrim(_fields ->> 'website'), website),
    company_number  = coalesce(upper(regexp_replace(_fields ->> 'company_number', '\s', '', 'g')), company_number),
    cqc_id          = coalesce(upper(regexp_replace(_fields ->> 'cqc_id', '\s', '', 'g')), cqc_id),
    works           = coalesce(_works, works),
    areas           = coalesce(_areas, areas),
    status          = case when status in ('rejected', 'withdrawn') then 'draft' else status end,
    updated_at      = now()
  where id = _a.id
  returning * into _a;
  return public.business_application_json(_a);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. What Companies House said, by number. Staff and the function only.
-- ---------------------------------------------------------------------------
create table public.company_lookups (
  number     text primary key check (number ~ '^[A-Z0-9]{8}$'),
  found      boolean not null,
  name       text not null default '',
  status     text not null default '',
  closed_on  date,
  address    text not null default '',
  checked_at timestamptz not null default now()
);
alter table public.company_lookups enable row level security;
revoke all on public.company_lookups from public, anon, authenticated;
grant select, insert, update on public.company_lookups to service_role;

-- How often one person may look companies up.
create table public.company_lookup_calls (
  user_id uuid not null references auth.users(id) on delete cascade,
  at      timestamptz not null default now()
);
create index company_lookup_calls_user on public.company_lookup_calls (user_id, at);
alter table public.company_lookup_calls enable row level security;
revoke all on public.company_lookup_calls from public, anon, authenticated;

-- Business accounts only: 30 a day each.
create function public.claim_company_lookup()
returns boolean
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid uuid := auth.uid();
  _n   int;
begin
  if not exists (select 1 from public.profiles p
                 where p.id = _uid and p.account_type = 'business' and p.account_status = 'active') then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('company_lookup:' || _uid::text, 0));
  delete from public.company_lookup_calls where user_id = _uid and at < now() - interval '1 day';
  select count(*) into _n from public.company_lookup_calls where user_id = _uid;
  if _n >= 30 then return false; end if;
  insert into public.company_lookup_calls (user_id) values (_uid);
  return true;
end;
$$;
revoke all on function public.claim_company_lookup() from public, anon;
grant execute on function public.claim_company_lookup() to authenticated;
