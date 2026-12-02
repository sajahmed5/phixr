-- Rollback for 20261202140000_parent_consent_signup.
-- Sign-up closes again below each country's parent age, waiting accounts are made
-- active-but-private (run the expiry by hand first if they should go instead), 'join'
-- approvals are removed, and India's no-tracking and account-only switches are dropped.
-- Needs an app version without the waiting screen.

drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;

select pg_temp._patch('public._apply_follow_affinity(uuid, uuid)'::regprocedure,
  $f$  if _delta <= 0 or public._teen_rule(_follower, 'no_tracking') then
    return 0;$f$,
  $f$  if _delta <= 0 then
    return 0;$f$);
select pg_temp._patch('public.record_view_events(jsonb)'::regprocedure,
  $f$        where s.delta <> 0 and not public._teen_rule(_uid, 'no_tracking')$f$,
  $f$        where s.delta <> 0$f$);
select pg_temp._patch('public.record_swipe(uuid, text)'::regprocedure,
  $f$      if public._teen_rule(auth.uid(), 'no_tracking') then
        null;  -- no behavioural monitoring of this under-18 (country rule)
      elsif _direction = 'right' then$f$,
  $f$      if _direction = 'right' then$f$);

select cron.unschedule('expire-waiting-accounts');
drop function public.expire_waiting_accounts();
drop function public.parent_delete_target(text, uuid, uuid);
drop function public.my_join_status();

drop function public.parent_email_view(text);
create function public.parent_email_view(_token_hash text)
returns table(status text, expired boolean, child_handle text, child_name text, child_avatar_url text)
language sql stable security definer set search_path to ''
as $$
  select a.status, (a.status = 'pending' and a.expires_at < now()), c.handle, c.display_name, c.avatar_url
    from public.parent_approvals a join public.profiles c on c.id = a.child_id
   where a.token_hash = _token_hash and a.route = 'email';
$$;
revoke all on function public.parent_email_view(text) from public, anon, authenticated;
grant execute on function public.parent_email_view(text) to service_role;

drop function public.parent_email_request(uuid, text, text, text);
create function public.parent_email_request(_child uuid, _email text, _token_hash text)
returns table(id uuid, child_handle text, child_name text)
language plpgsql security definer set search_path to ''
as $$
declare _id uuid; _clean text := lower(trim(_email));
begin
  if not public._needs_parent(_child) then raise exception $m$parent_approval: a parent isn't needed for this account$m$; end if;
  if _clean !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' or length(_clean) > 254 then
    raise exception 'parent_approval: bad email';
  end if;
  if exists (select 1 from auth.users u join public.profiles p on p.id = u.id
             where lower(u.email) = _clean and (p.id = _child or p.age_band = 'minor')) then
    raise exception $m$parent_approval: use a parent's own email$m$;
  end if;
  if (select count(*) from public.parent_approvals a
       where a.child_id = _child and a.created_at > now() - interval '1 day') >= 5 then
    raise exception 'parent_approval: too many requests today';
  end if;
  update public.parent_approvals set status = 'cancelled', decided_at = now()
   where child_id = _child and status = 'pending';
  delete from public.notifications n
   where n.type = 'parent_request'
     and (n.payload->>'approval_id')::uuid in (select a.id from public.parent_approvals a where a.child_id = _child);
  insert into public.parent_approvals (child_id, route, parent_email_enc, token_hash)
  values (_child, 'email', public._enc(_clean), _token_hash) returning parent_approvals.id into _id;
  return query select _id, p.handle, p.display_name from public.profiles p where p.id = _child;
end;
$$;
revoke all on function public.parent_email_request(uuid, text, text) from public, anon, authenticated;
grant execute on function public.parent_email_request(uuid, text, text) to service_role;

drop function public.my_teen_approvals();
create function public.my_teen_approvals()
returns table(id uuid, child_handle text, child_name text, child_avatar_url text, decided_at timestamptz)
language sql stable security definer set search_path to ''
as $$
  select a.id, c.handle, c.display_name, c.avatar_url, a.decided_at
    from public.parent_approvals a join public.profiles c on c.id = a.child_id
   where a.parent_id = auth.uid() and a.status = 'approved'
   order by a.decided_at desc;
$$;
revoke all on function public.my_teen_approvals() from public, anon, authenticated;
grant execute on function public.my_teen_approvals() to authenticated;

drop function public.get_parent_request(uuid);
create function public.get_parent_request(_id uuid)
returns table(id uuid, status text, child_handle text, child_name text, child_avatar_url text, expired boolean)
language sql stable security definer set search_path to ''
as $$
  select a.id, a.status, c.handle, c.display_name, c.avatar_url,
         (a.status = 'pending' and a.expires_at < now())
    from public.parent_approvals a join public.profiles c on c.id = a.child_id
   where a.id = _id and a.parent_id = auth.uid();
$$;
revoke all on function public.get_parent_request(uuid) from public, anon, authenticated;
grant execute on function public.get_parent_request(uuid) to authenticated;

drop function public.request_parent_approval(text, text);
create function public.request_parent_approval(_parent_handle text)
returns uuid language plpgsql security definer set search_path to ''
as $$
declare _me uuid := auth.uid(); _parent uuid; _id uuid;
begin
  if _me is null then raise exception 'bad_request'; end if;
  if not public._needs_parent(_me) then raise exception $m$parent_approval: a parent isn't needed for this account$m$; end if;
  select p.id into _parent from public.profiles p
   where p.handle = lower(trim(leading '@' from trim(_parent_handle))) and p.account_status = 'active';
  if _parent is null or _parent = _me then raise exception 'parent_approval: account not found'; end if;
  if public.is_minor(_parent) then raise exception 'parent_approval: a parent must be 18 or over'; end if;
  if exists (select 1 from public.blocks b
             where (b.blocker_id = _me and b.blocked_id = _parent)
                or (b.blocker_id = _parent and b.blocked_id = _me)) then
    raise exception 'parent_approval: account not found';
  end if;
  if (select count(*) from public.parent_approvals a
       where a.child_id = _me and a.created_at > now() - interval '1 day') >= 5 then
    raise exception 'parent_approval: too many requests today';
  end if;
  perform public.cancel_parent_approval();
  insert into public.parent_approvals (child_id, route, parent_id)
  values (_me, 'account', _parent) returning id into _id;
  insert into public.notifications (user_id, type, actor_id, payload)
  values (_parent, 'parent_request', _me, jsonb_build_object('approval_id', _id));
  return _id;
end;
$$;
revoke all on function public.request_parent_approval(text) from public, anon, authenticated;
grant execute on function public.request_parent_approval(text) to authenticated;

select pg_temp._patch('public.my_parent_approval()'::regprocedure,
  $f$where x.child_id = auth.uid() and x.purpose = 'public'$f$, 'where x.child_id = auth.uid()');

create or replace function public._parent_end(_id uuid, _status text)
returns void language plpgsql security definer set search_path to ''
as $$
declare _child uuid;
begin
  update public.parent_approvals set status = _status, decided_at = now()
   where id = _id returning child_id into _child;
  if _status = 'withdrawn' and public._needs_parent(_child) then
    update public.profiles set is_private = true where id = _child;
  end if;
  insert into public.notifications (user_id, type, payload)
  values (_child, 'parent_update', jsonb_build_object('outcome', _status));
end;
$$;

create or replace function public._parent_approve(_id uuid)
returns void language plpgsql security definer set search_path to ''
as $$
declare _child uuid;
begin
  select child_id into _child from public.parent_approvals where id = _id;
  update public.parent_approvals set status = 'withdrawn', decided_at = now()
   where child_id = _child and status = 'approved' and id <> _id;
  update public.parent_approvals set status = 'approved', decided_at = now() where id = _id;
  update public.profiles set is_private = false where id = _child;
  insert into public.notifications (user_id, type, payload)
  values (_child, 'parent_update', jsonb_build_object('outcome', 'approved'));
end;
$$;

delete from public.parent_approvals where purpose = 'join';
drop index public.parent_approvals_one_pending;
drop index public.parent_approvals_one_approved;
alter table public.parent_approvals drop column purpose;
create unique index parent_approvals_one_pending on public.parent_approvals (child_id) where status = 'pending';
create unique index parent_approvals_one_approved on public.parent_approvals (child_id) where status = 'approved';

drop trigger a_awaiting_parent on public.profiles;
drop trigger a_awaiting_parent on public.follows;
drop trigger a_awaiting_parent on public.stories;
drop trigger a_awaiting_parent on public.messages;
drop trigger a_awaiting_parent on public.comments;
drop trigger a_awaiting_parent on public.posts;
drop function public.tg_not_awaiting_parent();
drop trigger profiles_parent_join on public.profiles;
drop function public.tg_profiles_parent_join();
update public.profiles set account_status = 'active' where account_status = 'awaiting_parent';
alter table public.profiles drop constraint profiles_account_status_check;
alter table public.profiles add constraint profiles_account_status_check
  check (account_status in ('active', 'suspended', 'banned', 'frozen'));

create or replace function public.my_teen_rules()
returns jsonb language sql stable security definer set search_path to ''
as $$
  select case when public.is_minor(auth.uid()) then jsonb_build_object(
           'follow_invite_only', public._teen_rule(auth.uid(), 'follow_invite_only'),
           'no_suggestions',     public._teen_rule(auth.uid(), 'no_suggestions'),
           'dm_friends_only',    public._teen_rule(auth.uid(), 'dm_friends_only'),
           'no_location',        public._teen_rule(auth.uid(), 'no_location'),
           'public_teens_only',  public._teen_rule(auth.uid(), 'public_teens_only'),
           'needs_parent',       public._needs_parent(auth.uid()))
         else '{}'::jsonb end;
$$;
create or replace function public._teen_rule(_user uuid, _rule text)
returns boolean language sql stable security definer set search_path to ''
as $$
  select coalesce(bool_or(case _rule
           when 'follow_invite_only' then r.teen_follow_invite_only
           when 'no_suggestions'     then r.teen_no_suggestions
           when 'dm_friends_only'    then r.teen_dm_friends_only
           when 'no_location'        then r.teen_no_location
           when 'public_teens_only'  then r.teen_public_teens_only
         end), false)
    from public.country_rules r
   where r.code = any(coalesce(public._rule_countries(_user), '{}'));
$$;
create or replace function public._min_age(_country text, _us_state text default null)
returns integer language sql stable security definer set search_path to ''
as $$
  select greatest(13, coalesce(max(r.min_age), 13), coalesce(max(r.parent_join_below), 0))::integer
    from public.country_rules r
   where r.code = _country or (_country = 'US' and r.code = 'US-' || _us_state);
$$;
update public.country_rules set min_age = 13 where code = 'US-FL';
update public.country_rules set note = 'DPDP Act: verifiable parental consent for under-18s (rules phasing in to 2027)' where code = 'IN';
alter table public.country_rules drop column teen_no_tracking, drop column parent_consent_account_only;

drop function pg_temp._patch(regprocedure, text, text);
