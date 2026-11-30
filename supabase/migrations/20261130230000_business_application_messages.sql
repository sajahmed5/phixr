-- ============================================================================
-- 20261130230000_business_application_messages
--
-- Business approval plan, step one, for the app screens:
--   * "Message the Phixr team" on a business application. Messages and replies
--     are kept with the application's history, so they show in the portal's
--     Business applications page. Nobody reads the table directly.
--   * The areas an approved company covers, on its profile. Text only: never a pin.
-- ============================================================================

-- Business → team. Only once an application has been sent; five a day.
create function public.send_business_application_message(_message text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  _uid uuid := auth.uid();
  _a   public.business_applications;
  _m   text := btrim(coalesce(_message, ''));
begin
  if not exists (select 1 from public.profiles p
                 where p.id = _uid and p.account_type = 'business' and p.account_status = 'active') then
    raise exception 'business_application: not a business account';
  end if;
  if char_length(_m) not between 1 and 1000 then
    raise exception 'business_application: message must be 1 to 1000 characters';
  end if;
  -- The row lock also stops two sends at once slipping past the daily limit.
  select * into _a from public.business_applications where business_id = _uid for update;
  if _a.id is null or _a.submitted_at is null then
    raise exception 'business_application: send the application first';
  end if;
  if (select count(*) from public.business_application_events e
      where e.application_id = _a.id and e.kind = 'message' and e.at > now() - interval '24 hours') >= 5 then
    raise exception 'business_application: too many messages';
  end if;
  insert into public.business_application_events (application_id, actor, kind, message)
  values (_a.id, _uid, 'message', _m);
end;
$$;

-- The conversation, oldest first. Which member of staff replied is never shown.
create function public.get_my_business_application_messages()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id, 'at', m.at, 'message', m.message,
    'from', case when m.kind = 'reply' then 'phixr' else 'business' end) order by m.id), '[]'::jsonb)
  from (
    select e.id, e.at, e.kind, e.message
    from public.business_application_events e
    join public.business_applications a on a.id = e.application_id
    where a.business_id = auth.uid() and e.kind in ('message', 'reply')
    order by e.id desc limit 50
  ) m;
$$;

-- Team → business. Service role only; the portal checks the person is staff.
create function public.reply_business_application(_id uuid, _admin uuid, _message text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  _a public.business_applications;
  _m text := btrim(coalesce(_message, ''));
begin
  if not exists (select 1 from public.admin_users u where u.user_id = _admin) then
    raise exception 'decide: not staff';
  end if;
  if char_length(_m) not between 1 and 1000 then
    raise exception 'decide: a reply must be 1 to 1000 characters';
  end if;
  select * into _a from public.business_applications where id = _id for update;
  if _a.id is null then raise exception 'decide: not found'; end if;
  if _a.business_id = _admin then raise exception 'decide: your own application'; end if;
  insert into public.business_application_events (application_id, actor, kind, message)
  values (_id, _admin, 'reply', _m);
  insert into public.admin_audit_log (admin_id, action, target_type, target_id, target_user_id, reason, metadata)
  values (_admin, 'business_application_reply', 'business_application', _id, _a.business_id, _m,
          jsonb_build_object('trading_name', _a.trading_name));
  insert into public.notifications (user_id, type, payload)
  values (_a.business_id, 'moderation', jsonb_build_object('kind', 'business_application', 'decision', 'reply',
    'message', 'The Phixr team replied: ' || _m));
end;
$$;

revoke all on function public.send_business_application_message(text),
  public.get_my_business_application_messages() from public, anon;
grant execute on function public.send_business_application_message(text),
  public.get_my_business_application_messages() to authenticated, service_role;
revoke all on function public.reply_business_application(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.reply_business_application(uuid, uuid, text) to service_role;

-- Same as before, plus the areas of an approved company that goes to its customers.
create or replace function public.get_business_extras(_business uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'business_hours', pr.business_hours,
    'menu_url', pr.menu_url,
    'booking_url', pr.booking_url,
    'areas', coalesce((
      select to_jsonb(a.areas) from public.business_applications a
      where a.business_id = pr.id and a.status = 'approved'
        and 'goes_to_customers' = any(a.works)), '[]'::jsonb))
  from public.profiles pr
  where pr.id = _business and pr.account_type = 'business'
    and pr.account_status = 'active';
$$;
