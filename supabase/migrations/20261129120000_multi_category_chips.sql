-- #90 (28 Nov): the Food / Drink / Shops / Things to do chips can be combined.
-- The app sends the selected chips as one comma-separated value ("food,drink");
-- a post matches if it's in ANY of them. A single value works exactly as before,
-- so older app builds are unaffected. Every search and map RPC filters through
-- post_in_category, so this one change covers grid, swipe deck and map pins.

create or replace function public.post_in_category(_post_id uuid, _category text)
returns boolean
language sql
stable
set search_path to ''
as $fn$
  select coalesce(btrim(_category), '') = ''
    or exists (
      select 1
      from unnest(string_to_array(_category, ',')) as g(name)
      where exists (select 1 from public.posts p
                    join public.venues v on v.id = p.venue_id
                    where p.id = _post_id
                      and public.venue_in_category_group(v.category, btrim(g.name)))
         or exists (select 1 from public.post_tags pt
                    join public.tags t on t.id = pt.tag_id
                    where pt.post_id = _post_id
                      and t.name = any(public.category_group_tags(btrim(g.name))))
    );
$fn$;
