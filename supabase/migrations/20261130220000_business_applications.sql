-- ============================================================================
-- 20261130220000_business_applications
--
-- Business approval plan, step one (docs/business-verification-plan.md): the
-- company is approved separately from its places.
--   * business_applications: one per business account. Draft → submitted →
--     approved / more_info / rejected; withdrawn when it goes back to personal.
--   * business_application_events: what happened and when, kept for staff.
--   * Nobody reads or writes these tables directly. The owner uses the three
--     functions below; staff decide through decide_business_application
--     (service role only), which saves the decision, the event, the audit entry
--     and the notification together.
--   * account_tick(): 'company' for an approved company, 'person' for a person
--     staff verified, else null. Nothing shows it yet.
-- ============================================================================

create table public.business_applications (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null unique references public.profiles(id) on delete cascade,
  status          text not null default 'draft'
                  check (status in ('draft', 'submitted', 'more_info', 'approved', 'rejected', 'withdrawn')),
  trading_name    text not null default '' check (char_length(trading_name) <= 80),
  registered_name text not null default '' check (char_length(registered_name) <= 120),
  business_type   text not null default '' check (char_length(business_type) <= 60),
  website         text not null default '' check (char_length(website) <= 200),
  company_number  text not null default '' check (company_number = '' or company_number ~ '^[A-Z0-9]{6,10}$'),
  works           text[] not null default '{}'
                  check (works <@ array['office', 'customers_visit', 'goes_to_customers', 'online']),
  areas           text[] not null default '{}' check (cardinality(areas) <= 30),
  -- Shown to the business. Staff-only notes live in internal_note.
  decision_reason text check (char_length(decision_reason) <= 1000),
  internal_note   text check (char_length(internal_note) <= 2000),
  submitted_at    timestamptz,
  decided_at      timestamptz,
  decided_by      uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index business_applications_status_idx on public.business_applications (status, submitted_at);

create table public.business_application_events (
  id             bigint generated always as identity primary key,
  application_id uuid not null references public.business_applications(id) on delete cascade,
  at             timestamptz not null default now(),
  actor          uuid,
  kind           text not null,
  message        text,
  -- What was sent or decided on, so later edits can't rewrite history.
  snapshot       jsonb not null default '{}'
);
create index business_application_events_app_idx on public.business_application_events (application_id, at);

alter table public.business_applications enable row level security;
alter table public.business_application_events enable row level security;
revoke all on public.business_applications, public.business_application_events from anon, authenticated;
grant select, insert, update, delete on public.business_applications, public.business_application_events to service_role;

-- What the owner may see: everything but the staff-only fields.
create function public.business_application_json(_a public.business_applications)
returns jsonb
language sql
stable
set search_path to ''
as $$
  select jsonb_build_object(
    'status', _a.status, 'trading_name', _a.trading_name, 'registered_name', _a.registered_name,
    'business_type', _a.business_type, 'website', _a.website, 'company_number', _a.company_number,
    'works', to_jsonb(_a.works), 'areas', to_jsonb(_a.areas), 'decision_reason', _a.decision_reason,
    'submitted_at', _a.submitted_at, 'decided_at', _a.decided_at);
$$;
revoke all on function public.business_application_json(public.business_applications) from public, anon, authenticated;

create function public.get_my_business_application()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select public.business_application_json(a)
  from public.business_applications a where a.business_id = auth.uid();
$$;

create function public.save_business_application(_fields jsonb)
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
    website         = coalesce(btrim(_fields ->> 'website'), website),
    company_number  = coalesce(upper(regexp_replace(_fields ->> 'company_number', '\s', '', 'g')), company_number),
    works           = coalesce(_works, works),
    areas           = coalesce(_areas, areas),
    -- A rejected or withdrawn application being edited is a new draft; one we asked
    -- for more about stays marked so, until it's sent again.
    status          = case when status in ('rejected', 'withdrawn') then 'draft' else status end,
    updated_at      = now()
  where id = _a.id
  returning * into _a;
  return public.business_application_json(_a);
end;
$$;

create function public.submit_business_application()
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid uuid := auth.uid();
  _a   public.business_applications;
begin
  if not exists (select 1 from public.profiles p
                 where p.id = _uid and p.account_type = 'business' and p.account_status = 'active') then
    raise exception 'business_application: not a business account';
  end if;
  select * into _a from public.business_applications where business_id = _uid for update;
  if _a.id is null or _a.status not in ('draft', 'more_info') then
    raise exception 'business_application: nothing to submit';
  end if;
  if _a.trading_name = '' then raise exception 'business_application: missing trading_name'; end if;
  if _a.registered_name = '' then raise exception 'business_application: missing registered_name'; end if;
  if _a.business_type = '' then raise exception 'business_application: missing business_type'; end if;
  if cardinality(_a.works) = 0 then raise exception 'business_application: missing works'; end if;
  if 'goes_to_customers' = any(_a.works) and cardinality(_a.areas) = 0 then
    raise exception 'business_application: missing areas';
  end if;
  update public.business_applications
     set status = 'submitted', submitted_at = now(), decided_at = null, decided_by = null, updated_at = now()
   where id = _a.id returning * into _a;
  insert into public.business_application_events (application_id, actor, kind, snapshot)
  values (_a.id, _uid, 'submitted', public.business_application_json(_a));
  return public.business_application_json(_a);
end;
$$;

-- Staff decision. Service role only; the portal checks the person is staff.
create function public.decide_business_application(
  _id uuid, _admin uuid, _decision text, _reason text default null, _internal text default null)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  _a  public.business_applications;
  _r  text := nullif(btrim(coalesce(_reason, '')), '');
  _ok boolean;
begin
  if not exists (select 1 from public.admin_users u where u.user_id = _admin) then
    raise exception 'decide: not staff';
  end if;
  select * into _a from public.business_applications where id = _id for update;
  if _a.id is null then raise exception 'decide: not found'; end if;
  if _a.business_id = _admin then raise exception 'decide: your own application'; end if;

  _ok := case _decision
    when 'approved'  then _a.status = 'submitted'
    when 'more_info' then _a.status = 'submitted'
    when 'rejected'  then _a.status = 'submitted'
    when 'withdrawn' then _a.status = 'approved'
    else false end;
  if not _ok then raise exception 'decide: can''t set % from %', _decision, _a.status; end if;
  if _decision <> 'approved' and _r is null then raise exception 'decide: give a reason'; end if;
  if _decision = 'approved' and not exists (
    select 1 from public.profiles p where p.id = _a.business_id
      and p.account_type = 'business' and p.account_status = 'active') then
    raise exception 'decide: not an active business account';
  end if;

  update public.business_applications
     set status = _decision, decision_reason = _r, decided_at = now(), decided_by = _admin, updated_at = now(),
         internal_note = coalesce(nullif(btrim(coalesce(_internal, '')), ''), internal_note)
   where id = _id returning * into _a;
  insert into public.business_application_events (application_id, actor, kind, message, snapshot)
  values (_id, _admin, _decision, _r, public.business_application_json(_a));
  insert into public.admin_audit_log (admin_id, action, target_type, target_id, target_user_id, reason, metadata)
  values (_admin, 'business_application_' || _decision, 'business_application', _id, _a.business_id, _r,
          jsonb_build_object('trading_name', _a.trading_name));
  insert into public.notifications (user_id, type, payload)
  values (_a.business_id, 'moderation', jsonb_build_object('kind', 'business_application', 'decision', _decision,
    'message', case _decision
      when 'approved'  then 'Your company is approved on Phixr.'
      when 'more_info' then 'We need a bit more to approve your company: ' || _r
      when 'rejected'  then 'Your company wasn’t approved: ' || _r
      else 'Your company’s approval was removed: ' || _r end));
end;
$$;

create function public.account_tick(_id uuid)
returns text
language sql
stable
security definer
set search_path to ''
as $$
  select case
    when p.account_status <> 'active' then null
    when p.account_type = 'business' and exists (
      select 1 from public.business_applications a
      where a.business_id = p.id and a.status = 'approved') then 'company'
    when p.verified and p.age_band = 'adult' then 'person'
  end
  from public.profiles p where p.id = _id;
$$;

revoke all on function public.get_my_business_application(), public.save_business_application(jsonb),
  public.submit_business_application(), public.account_tick(uuid) from public, anon;
grant execute on function public.get_my_business_application(), public.save_business_application(jsonb),
  public.submit_business_application(), public.account_tick(uuid) to authenticated, service_role;
revoke all on function public.decide_business_application(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.decide_business_application(uuid, uuid, text, text, text) to service_role;

-- Going back to personal ends the company's approval; a new one needs a new check.
create or replace function public.set_account_type(_type text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare _uid uuid := auth.uid();
begin
  if _type not in ('personal', 'business') then
    raise exception 'set_account_type: bad type';
  end if;
  if _type = 'business' and exists (
    select 1 from public.profiles pr where pr.id = _uid and pr.age_band = 'minor'
  ) then
    raise exception 'set_account_type: business accounts are 18+';
  end if;
  update public.profiles set account_type = _type where id = _uid;
  if _type = 'personal' then
    delete from public.business_venues where business_id = _uid;
    with w as (
      update public.business_applications set status = 'withdrawn', updated_at = now()
      where business_id = _uid and status in ('submitted', 'more_info', 'approved') returning id)
    insert into public.business_application_events (application_id, actor, kind, message)
    select id, _uid, 'withdrawn', 'Switched to a personal account' from w;
  end if;
end;
$$;
