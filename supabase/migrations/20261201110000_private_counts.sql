-- ============================================================================
-- 20261201110000_private_counts
--
-- Two numbers that told people about posts they can't see.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Tags: count public, approved posts only, and don't list a tag nobody has used publicly.
--    (A group-only post's tag showed in Search with "1 post".)
-- ---------------------------------------------------------------------------
create or replace function public.tg_post_tags_usage()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if tg_op = 'INSERT' then
    update public.tags set usage_count = usage_count + 1
    where id = new.tag_id and exists (
      select 1 from public.posts p
      where p.id = new.post_id and p.visibility = 'public' and p.moderation_status = 'approved');
    return new;
  end if;
  -- Gone with its post? Then tg_posts_tags_usage has already counted it out.
  update public.tags set usage_count = greatest(usage_count - 1, 0)
  where id = old.tag_id and exists (
    select 1 from public.posts p
    where p.id = old.post_id and p.visibility = 'public' and p.moderation_status = 'approved');
  return old;
end $$;

create or replace function public.tg_posts_tags_usage()
returns trigger language plpgsql security definer set search_path to '' as $$
declare
  _was boolean := old.visibility = 'public' and old.moderation_status = 'approved';
  _now boolean := tg_op = 'UPDATE' and new.visibility = 'public' and new.moderation_status = 'approved';
begin
  if _was is distinct from _now then
    update public.tags t
    set usage_count = greatest(t.usage_count + case when _now then 1 else -1 end, 0)
    from public.post_tags pt
    where pt.post_id = old.id and pt.tag_id = t.id;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
revoke all on function public.tg_posts_tags_usage() from public, anon, authenticated;

create trigger posts_tags_usage after update of visibility, moderation_status on public.posts
  for each row execute function public.tg_posts_tags_usage();
-- Before: its tags go with it.
create trigger posts_tags_usage_gone before delete on public.posts
  for each row execute function public.tg_posts_tags_usage();

update public.tags t set usage_count = c.n
from (
  select t2.id, count(p.id)::int as n
  from public.tags t2
  left join public.post_tags pt on pt.tag_id = t2.id
  left join public.posts p on p.id = pt.post_id and p.visibility = 'public' and p.moderation_status = 'approved'
  group by t2.id
) c
where c.id = t.id and t.usage_count is distinct from c.n;

create or replace function public.search_tags(_q text, _limit integer default 20)
returns table(name text, usage_count integer, is_following boolean)
language sql stable security definer set search_path to '' as $$
  select t.name, t.usage_count,
    exists (select 1 from public.user_tags ut where ut.user_id = auth.uid() and ut.tag_id = t.id and ut.is_followed)
  from public.tags t
  where _q <> '' and t.name ilike _q || '%' and t.usage_count > 0
  order by (t.name = lower(_q)) desc, t.usage_count desc, t.name
  limit greatest(_limit, 0);
$$;

-- ---------------------------------------------------------------------------
-- 2. A profile's post count: the posts the person looking can see. A locked account still
--    shows its total, as it says it's private.
-- ---------------------------------------------------------------------------
do $$
declare
  _def text := pg_get_functiondef('public.get_profile_overview(text)'::regprocedure);
  _was text := $w$            or po.visibility in ('public', 'private')
            or (po.visibility = 'groups' and public.viewer_in_post_groups(po.id)))),$w$;
  _now text := $n$            or (po.moderation_status = 'approved'
                and (po.visibility = 'public'
                     or (po.visibility = 'private' and (p.is_private or public.is_accepted_follower_of(p.id)))
                     or (po.visibility = 'groups' and public.is_accepted_follower_of(p.id)
                         and public.viewer_in_post_groups(po.id)))))),$n$;
begin
  if (length(_def) - length(replace(_def, _was, ''))) / length(_was) <> 1 then
    raise exception 'get_profile_overview: text not found exactly once';
  end if;
  execute replace(_def, _was, _now);
end $$;
