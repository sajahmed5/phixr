-- ============================================================================
-- 20261202120000_parent_approval
--
-- Under-16s need a parent to make their account public (Saj, 2 December 2026,
-- following Instagram/TikTok). 16- and 17-year-olds decide for themselves (the app
-- warns them first). "Public" for any under-18 already means under-18s only
-- (20261202110000_teen_safety_rules).
--
-- Two ways for a parent to approve:
--   * Parent has a Phixr account: the teen names it, the parent gets an alert and
--     approves in the app (stating how they're related).
--   * No account: the teen enters the parent's email. An Edge Function
--     (parent-approval) emails a private link; on joinphixr.com the parent enters their
--     name, relationship, email and date of birth and approves or declines. The link is
--     never shown to the teen — only a hash of it is stored here.
-- On approval the account goes public; the parent can withdraw at any time, which
-- makes it private again. Approval stops mattering at 16.
-- ============================================================================

-- Is this person under 16? From the encrypted date of birth (no stored copy).
create function public._is_under_16(_user uuid)
returns boolean language sql stable security definer set search_path to ''
as $$
  select coalesce((
    select extract(year from age((now() at time zone 'Europe/London')::date,
                                 public._dec(p.date_of_birth_enc)::date)) < 16
      from public.profiles p where p.id = _user and p.date_of_birth_enc is not null), false);
$$;
revoke all on function public._is_under_16(uuid) from public, anon, authenticated;

create table public.parent_approvals (
  id              uuid primary key default gen_random_uuid(),
  child_id        uuid not null references public.profiles(id) on delete cascade,
  route           text not null check (route in ('account', 'email')),
  parent_id       uuid references public.profiles(id) on delete set null,   -- account route
  parent_email_enc bytea,                                                  -- email route
  token_hash      text unique,                                             -- email route
  parent_name     text,
  parent_relation text check (parent_relation in
                    ('mother', 'father', 'parent', 'step_parent', 'guardian', 'grandparent', 'carer')),
  parent_dob_enc  bytea,                                                   -- email route
  status          text not null default 'pending'
                    check (status in ('pending', 'approved', 'declined', 'withdrawn', 'cancelled')),
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null default now() + interval '7 days',
  decided_at      timestamptz,
  check (route <> 'account' or parent_id is not null or status <> 'pending'),
  check (route <> 'email' or (token_hash is not null and parent_email_enc is not null))
);
create unique index parent_approvals_one_pending on public.parent_approvals (child_id) where status = 'pending';
create unique index parent_approvals_one_approved on public.parent_approvals (child_id) where status = 'approved';
create index parent_approvals_parent on public.parent_approvals (parent_id) where parent_id is not null;
-- Read and written only through the functions below.
alter table public.parent_approvals enable row level security;
revoke all on public.parent_approvals from public, anon, authenticated;

alter table public.notifications drop constraint notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type = any (array[
  'new_follower', 'follow_request', 'follow_accepted', 'comment', 'reply', 'comment_reaction',
  'reach_milestone', 'moderation', 'message', 'mention', 'like', 'report_update',
  'partnership_request', 'partnership_update', 'schedule_update', 'collab_invite', 'collab_update',
  'team_invite', 'new_login', 'creator_digest', 'video_update', 'backup_code_attempts',
  'follow_invite', 'parent_request', 'parent_update']));

-- ---------------------------------------------------------------------------
-- The rule: an under-16 can't go public without an approval in force.
-- ---------------------------------------------------------------------------
create function public.tg_profiles_under16_public()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if old.is_private and not new.is_private and public._is_under_16(new.id)
     and not exists (select 1 from public.parent_approvals a
                     where a.child_id = new.id and a.status = 'approved') then
    raise exception 'parent_approval_needed: under-16s need a parent to make their account public';
  end if;
  return new;
end;
$$;
revoke all on function public.tg_profiles_under16_public() from public, anon, authenticated;
create trigger profiles_under16_public
  before update of is_private on public.profiles
  for each row execute function public.tg_profiles_under16_public();

-- Under-16s who are public today without a parent go private (their "Everyone" posts
-- become "Followers", remembered, by 20261202100000's trigger).
update public.profiles p set is_private = true
 where not p.is_private and p.age_band = 'minor' and public._is_under_16(p.id);

-- ---------------------------------------------------------------------------
-- Shared steps
-- ---------------------------------------------------------------------------
-- Approve: record it, end any earlier approval, make the account public, tell the teen.
create function public._parent_approve(_id uuid)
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
revoke all on function public._parent_approve(uuid) from public, anon, authenticated;

-- Decline or withdraw. A withdrawal makes an under-16 private again.
create function public._parent_end(_id uuid, _status text)
returns void language plpgsql security definer set search_path to ''
as $$
declare _child uuid;
begin
  update public.parent_approvals set status = _status, decided_at = now()
   where id = _id returning child_id into _child;
  if _status = 'withdrawn' and public._is_under_16(_child) then
    update public.profiles set is_private = true where id = _child;
  end if;
  insert into public.notifications (user_id, type, payload)
  values (_child, 'parent_update', jsonb_build_object('outcome', _status));
end;
$$;
revoke all on function public._parent_end(uuid, text) from public, anon, authenticated;

-- Pending requests older than a week no longer count.
create function public._parent_expire(_child uuid)
returns void language sql security definer set search_path to ''
as $$
  update public.parent_approvals set status = 'cancelled'
   where child_id = _child and status = 'pending' and expires_at < now();
$$;
revoke all on function public._parent_expire(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The teen's side
-- ---------------------------------------------------------------------------
-- What Settings shows: whether a parent is needed, and the latest request or approval.
create function public.my_parent_approval()
returns table(under_16 boolean, status text, route text, parent_handle text,
              parent_name text, parent_relation text, created_at timestamptz, decided_at timestamptz)
language plpgsql security definer set search_path to ''
as $$
begin
  perform public._parent_expire(auth.uid());
  return query
  select public._is_under_16(auth.uid()), a.status, a.route, pp.handle,
         coalesce(a.parent_name, pp.display_name), a.parent_relation, a.created_at, a.decided_at
    from (select 1) one
    left join lateral (
      select * from public.parent_approvals x
       where x.child_id = auth.uid()
       order by (x.status in ('pending', 'approved')) desc, x.created_at desc
       limit 1) a on true
    left join public.profiles pp on pp.id = a.parent_id;
end;
$$;
revoke all on function public.my_parent_approval() from public, anon, authenticated;
grant execute on function public.my_parent_approval() to authenticated;

-- Ask a parent who has a Phixr account. Returns the request id.
create function public.request_parent_approval(_parent_handle text)
returns uuid language plpgsql security definer set search_path to ''
as $$
declare _me uuid := auth.uid(); _parent uuid; _id uuid;
begin
  if _me is null then raise exception 'bad_request'; end if;
  if not public._is_under_16(_me) then raise exception 'parent_approval: only under-16s need this'; end if;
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

-- The teen takes back a waiting request.
create function public.cancel_parent_approval()
returns void language sql security definer set search_path to ''
as $$
  delete from public.notifications n
   where n.type = 'parent_request'
     and (n.payload->>'approval_id')::uuid in
         (select id from public.parent_approvals where child_id = auth.uid() and status = 'pending');
  update public.parent_approvals set status = 'cancelled', decided_at = now()
   where child_id = auth.uid() and status = 'pending';
$$;
revoke all on function public.cancel_parent_approval() from public, anon, authenticated;
grant execute on function public.cancel_parent_approval() to authenticated;

-- ---------------------------------------------------------------------------
-- The parent's side, in the app
-- ---------------------------------------------------------------------------
create function public.get_parent_request(_id uuid)
returns table(id uuid, status text, child_handle text, child_name text, child_avatar_url text,
              expired boolean)
language sql stable security definer set search_path to ''
as $$
  select a.id, a.status, c.handle, c.display_name, c.avatar_url,
         (a.status = 'pending' and a.expires_at < now())
    from public.parent_approvals a join public.profiles c on c.id = a.child_id
   where a.id = _id and a.parent_id = auth.uid();
$$;
revoke all on function public.get_parent_request(uuid) from public, anon, authenticated;
grant execute on function public.get_parent_request(uuid) to authenticated;

-- Approve (stating the relationship and confirming they're the parent or guardian) or decline.
create function public.respond_parent_request(_id uuid, _approve boolean, _relation text, _confirmed boolean)
returns text language plpgsql security definer set search_path to ''
as $$
declare _a public.parent_approvals;
begin
  select * into _a from public.parent_approvals where id = _id and parent_id = auth.uid();
  if _a.id is null then raise exception 'parent_approval: not found'; end if;
  if _a.status <> 'pending' or _a.expires_at < now() then return 'closed'; end if;
  if public.is_minor(auth.uid()) then raise exception 'parent_approval: a parent must be 18 or over'; end if;
  delete from public.notifications n
   where n.user_id = auth.uid() and n.type = 'parent_request' and n.payload->>'approval_id' = _id::text;
  if not _approve then
    perform public._parent_end(_id, 'declined');
    return 'declined';
  end if;
  if not coalesce(_confirmed, false) then raise exception 'parent_approval: please confirm you''re their parent or guardian'; end if;
  if _relation is null or _relation not in ('mother', 'father', 'parent', 'step_parent', 'guardian', 'grandparent', 'carer') then
    raise exception 'parent_approval: choose how you''re related';
  end if;
  update public.parent_approvals
     set parent_relation = _relation,
         parent_name = (select display_name from public.profiles where id = auth.uid())
   where id = _id;
  perform public._parent_approve(_id);
  return 'approved';
end;
$$;
revoke all on function public.respond_parent_request(uuid, boolean, text, boolean) from public, anon, authenticated;
grant execute on function public.respond_parent_request(uuid, boolean, text, boolean) to authenticated;

-- The teens a parent has approved, so they can withdraw.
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

create function public.withdraw_parent_approval(_id uuid)
returns boolean language plpgsql security definer set search_path to ''
as $$
begin
  if not exists (select 1 from public.parent_approvals
                 where id = _id and parent_id = auth.uid() and status = 'approved') then
    return false;
  end if;
  perform public._parent_end(_id, 'withdrawn');
  return true;
end;
$$;
revoke all on function public.withdraw_parent_approval(uuid) from public, anon, authenticated;
grant execute on function public.withdraw_parent_approval(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- The email route — called only by the parent-approval Edge Function (service role)
-- ---------------------------------------------------------------------------
-- The teen asked by email. The function generated the link; only its hash comes here.
create function public.parent_email_request(_child uuid, _email text, _token_hash text)
returns table(id uuid, child_handle text, child_name text)
language plpgsql security definer set search_path to ''
as $$
declare _id uuid; _clean text := lower(trim(_email));
begin
  if not public._is_under_16(_child) then raise exception 'parent_approval: only under-16s need this'; end if;
  if _clean !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' or length(_clean) > 254 then
    raise exception 'parent_approval: bad email';
  end if;
  -- Not the teen's own address, and not an address belonging to any under-18 account.
  if exists (select 1 from auth.users u join public.profiles p on p.id = u.id
             where lower(u.email) = _clean and (p.id = _child or p.age_band = 'minor')) then
    raise exception 'parent_approval: use a parent''s own email';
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

-- The email couldn't be sent: the request never happened.
create function public.parent_email_cancel(_id uuid)
returns void language sql security definer set search_path to ''
as $$
  update public.parent_approvals set status = 'cancelled', decided_at = now()
   where id = _id and route = 'email' and status = 'pending';
$$;
revoke all on function public.parent_email_cancel(uuid) from public, anon, authenticated;
grant execute on function public.parent_email_cancel(uuid) to service_role;

-- What the parent's web page shows.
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

-- The parent's answer from the web page. Approving needs their name, relationship, the
-- email the link was sent to, and a date of birth showing they're 18 or over.
create function public.parent_email_decide(_token_hash text, _approve boolean, _name text,
                                           _relation text, _email text, _dob date, _confirmed boolean)
returns text language plpgsql security definer set search_path to ''
as $$
declare _a public.parent_approvals;
begin
  select * into _a from public.parent_approvals where token_hash = _token_hash and route = 'email';
  if _a.id is null then raise exception 'parent_approval: not found'; end if;
  if _a.status <> 'pending' or _a.expires_at < now() then return 'closed'; end if;
  if not _approve then
    perform public._parent_end(_a.id, 'declined');
    return 'declined';
  end if;
  if not coalesce(_confirmed, false) then raise exception 'parent_approval: please confirm you''re their parent or guardian'; end if;
  if _name is null or length(trim(_name)) < 2 or length(trim(_name)) > 80 then
    raise exception 'parent_approval: enter your name';
  end if;
  if _relation is null or _relation not in ('mother', 'father', 'parent', 'step_parent', 'guardian', 'grandparent', 'carer') then
    raise exception 'parent_approval: choose how you''re related';
  end if;
  if lower(trim(coalesce(_email, ''))) <> public._dec(_a.parent_email_enc) then
    raise exception 'parent_approval: use the email address this link was sent to';
  end if;
  if _dob is null or _dob > now()::date or _dob < '1900-01-01'
     or extract(year from age(now()::date, _dob)) < 18 then
    raise exception 'parent_approval: a parent or guardian must be 18 or over';
  end if;
  update public.parent_approvals
     set parent_name = trim(_name), parent_relation = _relation, parent_dob_enc = public._enc(_dob::text)
   where id = _a.id;
  perform public._parent_approve(_a.id);
  return 'approved';
end;
$$;
revoke all on function public.parent_email_decide(text, boolean, text, text, text, date, boolean) from public, anon, authenticated;
grant execute on function public.parent_email_decide(text, boolean, text, text, text, date, boolean) to service_role;

-- Withdraw from the same link, at any time.
create function public.parent_email_withdraw(_token_hash text)
returns boolean language plpgsql security definer set search_path to ''
as $$
declare _id uuid;
begin
  select id into _id from public.parent_approvals
   where token_hash = _token_hash and route = 'email' and status = 'approved';
  if _id is null then return false; end if;
  perform public._parent_end(_id, 'withdrawn');
  return true;
end;
$$;
revoke all on function public.parent_email_withdraw(text) from public, anon, authenticated;
grant execute on function public.parent_email_withdraw(text) to service_role;
