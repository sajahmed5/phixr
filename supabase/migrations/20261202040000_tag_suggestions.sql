-- ============================================================================
-- 20261202040000_tag_suggestions
--
-- Typing "@" in a comment shows people to tag. This lists them: only people you
-- follow and people who follow you (accepted follows, not requests), people who follow
-- each other with you first, then people you follow, then people who follow you.
--
-- Left out: anyone blocked either way, closed or suspended accounts, and, when a post
-- is given, anyone who can't see that post (tagging them wouldn't alert them anyway:
-- see notify_mentions). A post the caller can't see itself gives an empty list, so this
-- can't be used to find out who can see someone else's post.
--
-- Signed-in users only. Saj agreed the plan, 2 December 2026.
-- ============================================================================

create or replace function public.tag_suggestions(
  _q text default '',
  _post_id uuid default null,
  _limit integer default 6)
returns table(id uuid, handle text, display_name text, avatar_url text, relation text)
language sql
stable
security definer
set search_path = ''
as $fn$
  with q as (
    -- What was typed after the @, with LIKE's wildcards made literal ("_" is common in handles).
    select replace(replace(replace(left(coalesce(_q, ''), 30), '\', '\\'), '%', '\%'), '_', '\_') as t
  ),
  links as (
    select f.followee_id as uid, true as i_follow, false as follows_me
      from public.follows f
     where f.follower_id = auth.uid() and f.status = 'accepted'
    union all
    select f.follower_id, false, true
      from public.follows f
     where f.followee_id = auth.uid() and f.status = 'accepted'
  ),
  people as (
    select l.uid, bool_or(l.i_follow) as i_follow, bool_or(l.follows_me) as follows_me
      from links l
     group by l.uid
  )
  select pr.id, pr.handle, pr.display_name, pr.avatar_url,
         case when pe.i_follow and pe.follows_me then 'mutual'
              when pe.i_follow then 'following'
              else 'follower' end
    from people pe
    join public.profiles pr on pr.id = pe.uid
    cross join q
   where auth.uid() is not null
     and pr.id <> auth.uid()
     and pr.account_status = 'active'
     and not exists (select 1 from public.blocks b
                      where (b.blocker_id = auth.uid() and b.blocked_id = pr.id)
                         or (b.blocker_id = pr.id and b.blocked_id = auth.uid()))
     and (q.t = ''
          or pr.handle ilike q.t || '%'
          or pr.display_name ilike q.t || '%'
          or pr.display_name ilike '% ' || q.t || '%')
     and (_post_id is null or (
          public.can_view_post(_post_id)
          and exists (
            select 1 from public.posts p
             where p.id = _post_id
               and (p.user_id = pr.id or (
                 not exists (select 1 from public.blocks b
                              where (b.blocker_id = p.user_id and b.blocked_id = pr.id)
                                 or (b.blocker_id = pr.id and b.blocked_id = p.user_id))
                 and (not p.sensitive or pr.age_band = 'adult')
                 and (p.visibility in ('public', 'ad')
                   or (p.visibility in ('private', 'groups')
                       and exists (select 1 from public.follows f
                                    where f.follower_id = pr.id and f.followee_id = p.user_id
                                      and f.status = 'accepted')
                       and (p.visibility = 'private' or exists (
                             select 1 from public.post_audience_groups pg
                             join public.audience_group_members m on m.group_id = pg.group_id
                            where pg.post_id = p.id and m.member_id = pr.id)))))))))
   order by
     case when pe.i_follow and pe.follows_me then 0 when pe.i_follow then 1 else 2 end,
     (q.t <> '' and pr.handle ilike q.t || '%') desc,
     pr.handle
   limit least(greatest(coalesce(_limit, 6), 0), 20);
$fn$;

revoke all on function public.tag_suggestions(text, uuid, integer) from public, anon, authenticated;
grant execute on function public.tag_suggestions(text, uuid, integer) to authenticated;
