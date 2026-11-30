-- ============================================================================
-- 20261130120000_explore_interests
--
-- Report #110 (Saj, 2026-11-30, layout B): the Search page leads with round
-- interest bubbles (Food, Pets, Travel …). Which interests, and in what order,
-- is a platform setting the team can edit (explore_interests, a JSON array of
-- tag names) — the most-used tags include place and business names (manchester,
-- auntyjis), which aren't interests. Each bubble shows the best-liked public
-- photo for that tag; tags with no public photo are left out.
-- Same visibility rules as the place page (public, approved, not sensitive,
-- active accounts, minors/adult deck rule, blocks both ways).
-- ============================================================================

insert into public.platform_settings (key, value, description, client_visible) values
  ('explore_interests',
   '["food", "pets", "travel", "nature", "cafe", "brunch", "coffee", "outdoors", "fashion", "fitness"]'::jsonb,
   'Interest bubbles at the top of Search, in order (tag names). Tags with no public photo are skipped (#110).',
   false)
on conflict (key) do nothing;

drop function if exists public.get_explore_interests(integer);
create function public.get_explore_interests(_limit integer default 10)
returns table(name text, post_count integer, thumbnail_urls text[])
language sql
stable
security definer
set search_path to ''
as $$
  with wanted as (
    select lower(btrim(v)) as name, ord
    from public.platform_settings ps,
         jsonb_array_elements_text(ps.value) with ordinality as e(v, ord)
    where ps.key = 'explore_interests' and jsonb_typeof(ps.value) = 'array'
  ),
  visible as (
    select t.name as tag, p.thumbnail_url,
           greatest(p.like_count - coalesce(bc.bot_like_count, 0), 0) as likes,
           p.created_at
    from wanted w
    join public.tags t on t.name = w.name
    join public.post_tags pt on pt.tag_id = t.id
    join public.posts p on p.id = pt.post_id
    left join public.post_bot_counts bc on bc.post_id = p.id
    where p.visibility = 'public'
      and p.moderation_status = 'approved'
      and not p.sensitive
      and p.media_type = 'image'
      and exists (select 1 from public.profiles pra
                  where pra.id = p.user_id and pra.account_status = 'active'
                    and (pra.age_band = 'adult' or public.is_minor(auth.uid())
                         or public.setting_numeric('teen_posts_in_adult_deck', 0) = 1))
      and not exists (select 1 from public.blocks b
                      where (b.blocker_id = auth.uid() and b.blocked_id = p.user_id)
                         or (b.blocker_id = p.user_id and b.blocked_id = auth.uid()))
  ),
  ranked as (
    select tag, thumbnail_url,
           count(*) over (partition by tag)::integer as n,
           row_number() over (partition by tag order by likes desc, created_at desc) as rn
    from visible
  )
  -- Up to 6 best photos per interest, so the app can give each bubble a different one.
  select r.tag, max(r.n), array_agg(r.thumbnail_url order by r.rn)
  from ranked r
  join wanted w on w.name = r.tag
  where r.rn <= 6
  group by r.tag, w.ord
  order by w.ord
  limit greatest(least(_limit, 20), 0);
$$;

revoke all on function public.get_explore_interests(integer) from public, anon;
grant execute on function public.get_explore_interests(integer) to authenticated;
