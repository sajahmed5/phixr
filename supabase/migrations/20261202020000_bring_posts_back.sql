-- ============================================================================
-- 20261202020000_bring_posts_back
--
-- 1. Going private can make every public post private, but going public again never offered
--    them back, so they stayed private for good. The posts that went private that way are
--    now remembered, and only those can be brought back: never one the person made private
--    themself. Changing a post's audience by hand forgets it.
-- 2. "Points earned" in Analytics counted points given back from a stopped boost, and
--    adjustments, as earned.
-- Found by tests 208 and 223, 1 December 2026.
-- ============================================================================

create table public.posts_made_private (
  post_id uuid primary key references public.posts (id) on delete cascade,
  at      timestamptz not null default now()
);
alter table public.posts_made_private enable row level security;
revoke all on public.posts_made_private from public, anon, authenticated;

-- Any later change of audience is the person's own choice, so it's no longer remembered.
create function public.tg_posts_forget_made_private()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if new.visibility is distinct from old.visibility then
    delete from public.posts_made_private m where m.post_id = new.id;
  end if;
  return null;
end;
$$;
revoke all on function public.tg_posts_forget_made_private() from public, anon, authenticated;
create trigger posts_forget_made_private after update of visibility on public.posts
  for each row execute function public.tg_posts_forget_made_private();

create or replace function public.set_all_my_posts_visibility(_visibility text)
returns integer
language plpgsql security definer set search_path to ''
as $$
declare _ids uuid[];
begin
  if _visibility = 'private' then
    with changed as (
      update public.posts set visibility = 'private', updated_at = now()
      where user_id = auth.uid() and visibility = 'public' returning id)
    select array_agg(id) into _ids from changed;
    insert into public.posts_made_private (post_id) select unnest(_ids);
  elsif _visibility = 'public' then
    with changed as (
      update public.posts p set visibility = 'public', updated_at = now()
      where p.user_id = auth.uid() and p.visibility = 'private'
        and exists (select 1 from public.posts_made_private m where m.post_id = p.id) returning p.id)
    select array_agg(id) into _ids from changed;
  else
    raise exception 'bad_visibility';
  end if;
  return coalesce(cardinality(_ids), 0);
end $$;

-- How many of my posts going public would bring back.
create function public.my_posts_made_private()
returns integer language sql stable security definer set search_path to ''
as $$
  select count(*)::integer from public.posts_made_private m
  join public.posts p on p.id = m.post_id
  where p.user_id = auth.uid() and p.visibility = 'private';
$$;
revoke all on function public.my_posts_made_private() from public, anon, authenticated;
grant execute on function public.my_posts_made_private() to authenticated;

do $$
declare _def text := pg_get_functiondef('public.get_creator_overview()'::regprocedure); _new text;
begin
  _new := replace(_def, 'l.user_id = auth.uid() and l.delta > 0
',
'l.user_id = auth.uid() and l.delta > 0
                               and l.reason not in (''boost_refund'', ''adjustment'')
');
  if (length(_new) - length(_def)) <> 2 * length('                               and l.reason not in (''boost_refund'', ''adjustment'')
') then raise exception 'get_creator_overview: expected two totals'; end if;
  execute _new;
end $$;
