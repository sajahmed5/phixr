-- ============================================================================
-- 20261202140000_parent_consent_signup
--
-- Where a law says a parent must agree before a child joins (country_rules.
-- parent_join_below: Brazil, India and five US states), the child can now sign up,
-- but the account waits — invisible, unable to post, comment, follow or message —
-- until a parent agrees (Saj, 2 December 2026). It reuses parent approval with a
-- second purpose, 'join'. No agreement within 14 days: the account is deleted.
-- Later the parent can pause the account (back to waiting) or delete it.
--
-- India (Digital Personal Data Protection Act; Rules 10 and 12, from 13 May 2027):
--   * parent_consent_account_only: consent only through the parent's own Phixr account
--     (identity and age details Phixr already holds, one of the routes Rule 10 allows).
--     The email route stays off there until a verified token (e.g. DigiLocker) or an
--     age check is added.
--   * teen_no_tracking: no behavioural monitoring of under-18s (section 9(3)) — Home
--     stops learning from their swipes, views and follows; interests they choose still
--     count. The app also switches analytics off for them.
-- ============================================================================

alter table public.country_rules
  add column teen_no_tracking            boolean not null default false,
  add column parent_consent_account_only boolean not null default false;

update public.country_rules set teen_no_tracking = true, parent_consent_account_only = true,
  note = 'DPDP Act: verifiable parental consent for under-18s; no tracking or behavioural monitoring of children (from 13 May 2027)'
 where code = 'IN';
-- Florida's HB 3 bars accounts under 14 outright; 14-15 need a parent.
update public.country_rules set min_age = 14 where code = 'US-FL';

-- Joining no longer closes below the parent age: the account waits for a parent instead.
create or replace function public._min_age(_country text, _us_state text default null)
returns integer language sql stable security definer set search_path to ''
as $$
  select greatest(13, coalesce(max(r.min_age), 13))::integer from public.country_rules r
  where r.code = _country or (_country = 'US' and r.code = 'US-' || _us_state);
$$;

create or replace function public._teen_rule(_user uuid, _rule text)
returns boolean language sql stable security definer set search_path to ''
as $$
  select coalesce(bool_or(case _rule
           when 'follow_invite_only'   then r.teen_follow_invite_only
           when 'no_suggestions'       then r.teen_no_suggestions
           when 'dm_friends_only'      then r.teen_dm_friends_only
           when 'no_location'          then r.teen_no_location
           when 'public_teens_only'    then r.teen_public_teens_only
           when 'no_tracking'          then r.teen_no_tracking
           when 'consent_account_only' then r.parent_consent_account_only
         end), false)
    from public.country_rules r
   where r.code = any(coalesce(public._rule_countries(_user), '{}'));
$$;

create or replace function public.my_teen_rules()
returns jsonb language sql stable security definer set search_path to ''
as $$
  select case when public.is_minor(auth.uid()) then jsonb_build_object(
           'follow_invite_only',   public._teen_rule(auth.uid(), 'follow_invite_only'),
           'no_suggestions',       public._teen_rule(auth.uid(), 'no_suggestions'),
           'dm_friends_only',      public._teen_rule(auth.uid(), 'dm_friends_only'),
           'no_location',          public._teen_rule(auth.uid(), 'no_location'),
           'public_teens_only',    public._teen_rule(auth.uid(), 'public_teens_only'),
           'no_tracking',          public._teen_rule(auth.uid(), 'no_tracking'),
           'consent_account_only', public._teen_rule(auth.uid(), 'consent_account_only'),
           'needs_parent',         public._needs_parent(auth.uid()))
         else '{}'::jsonb end;
$$;

-- ---------------------------------------------------------------------------
-- The waiting state
-- ---------------------------------------------------------------------------
alter table public.profiles drop constraint profiles_account_status_check;
alter table public.profiles add constraint profiles_account_status_check
  check (account_status in ('active', 'suspended', 'banned', 'frozen', 'awaiting_parent'));

-- A new account below its country's parent age starts waiting (and private).
create function public.tg_profiles_parent_join()
returns trigger language plpgsql security definer set search_path to ''
as $$
declare _age integer; _join integer;
begin
  if new.date_of_birth_enc is null then return new; end if;
  _age := extract(year from age((now() at time zone 'Europe/London')::date,
                                public._dec(new.date_of_birth_enc)::date))::integer;
  select coalesce(max(r.parent_join_below), 0) into _join from public.country_rules r
   where r.code in (new.country, 'US-' || new.us_state, public._seen_country());
  if _age < _join then
    new.account_status := 'awaiting_parent';
    new.is_private := true;
  end if;
  return new;
end;
$$;
revoke all on function public.tg_profiles_parent_join() from public, anon, authenticated;
-- Named to run after profiles_age_band, which encrypts the date of birth.
create trigger profiles_parent_join
  before insert on public.profiles
  for each row execute function public.tg_profiles_parent_join();

-- A waiting account can't post, comment, message, follow, add stories or a photo.
create function public.tg_not_awaiting_parent()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if exists (select 1 from public.profiles p
             where p.id = (to_jsonb(new) ->> tg_argv[0])::uuid and p.account_status = 'awaiting_parent') then
    raise exception 'awaiting_parent' using hint = 'A parent needs to agree first.';
  end if;
  return new;
end;
$$;
revoke all on function public.tg_not_awaiting_parent() from public, anon, authenticated;
create trigger a_awaiting_parent before insert on public.posts
  for each row execute function public.tg_not_awaiting_parent('user_id');
create trigger a_awaiting_parent before insert on public.comments
  for each row execute function public.tg_not_awaiting_parent('user_id');
create trigger a_awaiting_parent before insert on public.messages
  for each row execute function public.tg_not_awaiting_parent('sender_id');
create trigger a_awaiting_parent before insert on public.stories
  for each row execute function public.tg_not_awaiting_parent('user_id');
create trigger a_awaiting_parent before insert on public.follows
  for each row execute function public.tg_not_awaiting_parent('follower_id');
create trigger a_awaiting_parent before update of avatar_url, cover_url on public.profiles
  for each row when (new.avatar_url is distinct from old.avatar_url or new.cover_url is distinct from old.cover_url)
  execute function public.tg_not_awaiting_parent('id');

-- ---------------------------------------------------------------------------
-- Parent approval gets a purpose: 'public' (go public) or 'join' (have an account)
-- ---------------------------------------------------------------------------
alter table public.parent_approvals
  add column purpose text not null default 'public' check (purpose in ('public', 'join'));
drop index public.parent_approvals_one_pending;
drop index public.parent_approvals_one_approved;
create unique index parent_approvals_one_pending on public.parent_approvals (child_id, purpose) where status = 'pending';
create unique index parent_approvals_one_approved on public.parent_approvals (child_id, purpose) where status = 'approved';

create or replace function public._parent_approve(_id uuid)
returns void language plpgsql security definer set search_path to ''
as $$
declare _child uuid; _purpose text;
begin
  select child_id, purpose into _child, _purpose from public.parent_approvals where id = _id;
  update public.parent_approvals set status = 'withdrawn', decided_at = now()
   where child_id = _child and purpose = _purpose and status = 'approved' and id <> _id;
  update public.parent_approvals set status = 'approved', decided_at = now() where id = _id;
  if _purpose = 'join' then
    update public.profiles set account_status = 'active' where id = _child and account_status = 'awaiting_parent';
  else
    update public.profiles set is_private = false where id = _child;
  end if;
  insert into public.notifications (user_id, type, payload)
  values (_child, 'parent_update', jsonb_build_object('outcome', 'approved', 'purpose', _purpose));
end;
$$;

-- Decline or withdraw. Withdrawing an account approval pauses the account (back to waiting);
-- withdrawing a go-public approval makes it private again where a parent is needed.
create or replace function public._parent_end(_id uuid, _status text)
returns void language plpgsql security definer set search_path to ''
as $$
declare _child uuid; _purpose text;
begin
  update public.parent_approvals set status = _status, decided_at = now()
   where id = _id returning child_id, purpose into _child, _purpose;
  if _status = 'withdrawn' and _purpose = 'join' then
    update public.profiles set account_status = 'awaiting_parent' where id = _child and account_status = 'active';
  elsif _status = 'withdrawn' and public._needs_parent(_child) then
    update public.profiles set is_private = true where id = _child;
  end if;
  insert into public.notifications (user_id, type, payload)
  values (_child, 'parent_update', jsonb_build_object('outcome', _status, 'purpose', _purpose));
end;
$$;

-- Settings' go-public row only looks at go-public approvals.
drop function if exists pg_temp._patch(regprocedure, text, text);
create function pg_temp._patch(_fn regprocedure, _old text, _new text) returns void
language plpgsql as $$
declare _def text := pg_get_functiondef(_fn); _out text;
begin
  _out := replace(_def, _old, _new);
  if _out = _def then raise exception '%: fragment not found', _fn; end if;
  execute _out;
end $$;
select pg_temp._patch('public.my_parent_approval()'::regprocedure,
  'where x.child_id = auth.uid()', $f$where x.child_id = auth.uid() and x.purpose = 'public'$f$);

-- Ask a parent who has a Phixr account, to go public or (for a waiting account) to join.
drop function public.request_parent_approval(text);
create function public.request_parent_approval(_parent_handle text, _purpose text default 'public')
returns uuid language plpgsql security definer set search_path to ''
as $$
declare _me uuid := auth.uid(); _parent uuid; _id uuid;
begin
  if _me is null or _purpose not in ('public', 'join') then raise exception 'bad_request'; end if;
  if _purpose = 'join' then
    if not exists (select 1 from public.profiles where id = _me and account_status = 'awaiting_parent') then
      raise exception $m$parent_approval: your account doesn't need this$m$;
    end if;
  elsif not public._needs_parent(_me) then
    raise exception $m$parent_approval: a parent isn't needed for this account$m$;
  end if;
  select p.id into _parent from public.profiles p
   where p.handle = lower(trim(leading '@' from trim(_parent_handle))) and p.account_status = 'active';
  if _parent is null or _parent = _me then raise exception 'parent_approval: account not found'; end if;
  -- An identifiable adult: an active account whose date of birth shows 18 or over.
  if public.is_minor(_parent) or coalesce(public._age_years(_parent), 0) < 18 then
    raise exception 'parent_approval: a parent must be 18 or over';
  end if;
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
  insert into public.parent_approvals (child_id, route, parent_id, purpose)
  values (_me, 'account', _parent, _purpose) returning id into _id;
  insert into public.notifications (user_id, type, actor_id, payload)
  values (_parent, 'parent_request', _me, jsonb_build_object('approval_id', _id, 'purpose', _purpose));
  return _id;
end;
$$;
revoke all on function public.request_parent_approval(text, text) from public, anon, authenticated;
grant execute on function public.request_parent_approval(text, text) to authenticated;

drop function public.get_parent_request(uuid);
create function public.get_parent_request(_id uuid)
returns table(id uuid, status text, child_handle text, child_name text, child_avatar_url text,
              expired boolean, purpose text)
language sql stable security definer set search_path to ''
as $$
  select a.id, a.status, c.handle, c.display_name, c.avatar_url,
         (a.status = 'pending' and a.expires_at < now()), a.purpose
    from public.parent_approvals a join public.profiles c on c.id = a.child_id
   where a.id = _id and a.parent_id = auth.uid();
$$;
revoke all on function public.get_parent_request(uuid) from public, anon, authenticated;
grant execute on function public.get_parent_request(uuid) to authenticated;

drop function public.my_teen_approvals();
-- Includes accounts the parent paused, so they can delete them later.
create function public.my_teen_approvals()
returns table(id uuid, child_handle text, child_name text, child_avatar_url text, decided_at timestamptz,
              purpose text, status text)
language sql stable security definer set search_path to ''
as $$
  select a.id, c.handle, c.display_name, c.avatar_url, a.decided_at, a.purpose, a.status
    from public.parent_approvals a join public.profiles c on c.id = a.child_id
   where a.parent_id = auth.uid()
     and (a.status = 'approved' or (a.purpose = 'join' and a.status = 'withdrawn'))
   order by a.decided_at desc;
$$;
revoke all on function public.my_teen_approvals() from public, anon, authenticated;
grant execute on function public.my_teen_approvals() to authenticated;

-- The waiting screen.
create function public.my_join_status()
returns jsonb language sql stable security definer set search_path to ''
as $$
  select case when p.account_status = 'awaiting_parent' then jsonb_build_object(
           'waiting', true,
           'paused', exists (select 1 from public.parent_approvals x
                             where x.child_id = p.id and x.purpose = 'join' and x.status = 'withdrawn'),
           'account_only', public._teen_rule(p.id, 'consent_account_only'),
           'delete_after', p.created_at + interval '14 days',
           'status', a.status, 'route', a.route, 'parent_handle', pp.handle, 'asked_at', a.created_at)
         else jsonb_build_object('waiting', false) end
    from public.profiles p
    left join lateral (select * from public.parent_approvals x
                        where x.child_id = p.id and x.purpose = 'join'
                        order by x.created_at desc limit 1) a on true
    left join public.profiles pp on pp.id = a.parent_id
   where p.id = auth.uid();
$$;
revoke all on function public.my_join_status() from public, anon, authenticated;
grant execute on function public.my_join_status() to authenticated;

-- ---------------------------------------------------------------------------
-- The email route (Edge Function, service role)
-- ---------------------------------------------------------------------------
drop function public.parent_email_request(uuid, text, text);
create function public.parent_email_request(_child uuid, _email text, _token_hash text, _purpose text default 'public')
returns table(id uuid, child_handle text, child_name text)
language plpgsql security definer set search_path to ''
as $$
declare _id uuid; _clean text := lower(trim(_email));
begin
  if _purpose not in ('public', 'join') then raise exception 'bad_request'; end if;
  if _purpose = 'join' then
    if not exists (select 1 from public.profiles where profiles.id = _child and account_status = 'awaiting_parent') then
      raise exception $m$parent_approval: your account doesn't need this$m$;
    end if;
  elsif not public._needs_parent(_child) then
    raise exception $m$parent_approval: a parent isn't needed for this account$m$;
  end if;
  if public._teen_rule(_child, 'consent_account_only') then
    raise exception 'parent_approval: where you live, a parent must agree from their own Phixr account';
  end if;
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
  insert into public.parent_approvals (child_id, route, parent_email_enc, token_hash, purpose)
  values (_child, 'email', public._enc(_clean), _token_hash, _purpose) returning parent_approvals.id into _id;
  return query select _id, p.handle, p.display_name from public.profiles p where p.id = _child;
end;
$$;
revoke all on function public.parent_email_request(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.parent_email_request(uuid, text, text, text) to service_role;

drop function public.parent_email_view(text);
create function public.parent_email_view(_token_hash text)
returns table(status text, expired boolean, child_handle text, child_name text, child_avatar_url text,
              purpose text)
language sql stable security definer set search_path to ''
as $$
  select a.status, (a.status = 'pending' and a.expires_at < now()), c.handle, c.display_name, c.avatar_url,
         a.purpose
    from public.parent_approvals a join public.profiles c on c.id = a.child_id
   where a.token_hash = _token_hash and a.route = 'email';
$$;
revoke all on function public.parent_email_view(text) from public, anon, authenticated;
grant execute on function public.parent_email_view(text) to service_role;

-- Which child account may this parent delete? (Edge Function erases it, storage included.)
-- By link: the link's child. By account: the parent's own approved or pending 'join' request.
create function public.parent_delete_target(_token_hash text, _approval_id uuid, _parent uuid)
returns uuid language sql stable security definer set search_path to ''
as $$
  select a.child_id from public.parent_approvals a
   where a.purpose = 'join' and a.status in ('pending', 'approved', 'withdrawn')
     and ((_token_hash is not null and a.token_hash = _token_hash and a.route = 'email')
       or (_approval_id is not null and a.id = _approval_id and a.parent_id = _parent))
   limit 1;
$$;
revoke all on function public.parent_delete_target(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.parent_delete_target(text, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Nobody agreed within 14 days: the waiting account goes. (Never-approved accounts only:
-- they can't have posted or uploaded media; a paused account waits for its parent.)
-- ---------------------------------------------------------------------------
create function public.expire_waiting_accounts()
returns integer language plpgsql security definer set search_path to ''
as $$
declare _n integer;
begin
  with gone as (
    delete from auth.users u
     using public.profiles p
     where p.id = u.id and p.account_status = 'awaiting_parent'
       and p.created_at < now() - interval '14 days'
       and not exists (select 1 from public.parent_approvals a
                       where a.child_id = p.id and a.purpose = 'join' and a.status in ('approved', 'withdrawn'))
    returning u.id)
  select count(*) into _n from gone;
  return _n;
end;
$$;
revoke all on function public.expire_waiting_accounts() from public, anon, authenticated;
grant execute on function public.expire_waiting_accounts() to service_role;
select cron.schedule('expire-waiting-accounts', '20 3 * * *', 'select public.expire_waiting_accounts()');

-- ---------------------------------------------------------------------------
-- No tracking where the switch is on: swipes, views and follows don't teach interests
-- ---------------------------------------------------------------------------
select pg_temp._patch('public.record_swipe(uuid, text)'::regprocedure,
  $f$      if _direction = 'right' then
        update public.user_tags ut$f$,
  $f$      if public._teen_rule(auth.uid(), 'no_tracking') then
        null;  -- no behavioural monitoring of this under-18 (country rule)
      elsif _direction = 'right' then
        update public.user_tags ut$f$);
select pg_temp._patch('public.record_view_events(jsonb)'::regprocedure,
  $f$        from sized s
        where s.delta <> 0$f$,
  $f$        from sized s
        where s.delta <> 0 and not public._teen_rule(_uid, 'no_tracking')$f$);
select pg_temp._patch('public._apply_follow_affinity(uuid, uuid)'::regprocedure,
  $f$  if _delta <= 0 then
    return 0;$f$,
  $f$  if _delta <= 0 or public._teen_rule(_follower, 'no_tracking') then
    return 0;$f$);

drop function pg_temp._patch(regprocedure, text, text);
