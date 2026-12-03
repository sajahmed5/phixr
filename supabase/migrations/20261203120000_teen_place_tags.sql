-- ============================================================================
-- 20261203120000_teen_place_tags
--
-- Saj, 3 December 2026: under-18s may tag an exact place on a post (a café, a park), as
-- on Instagram, in every country including the UK — so teens can share food pictures with
-- each other. What keeps it safe:
--   * Adults never see an under-18's posts on a place page, the map or Local (get_venue_posts,
--     get_place_posts, get_map_pins*, get_cell_posts, search_posts_local already filter them
--     while teen_posts_in_adult_deck is 0). Other teens do see them.
--   * In the app, a teen's location is never automatic: no location unless they search for a
--     place by name for that post, after a warning; the phone's and photo's position aren't
--     used. (Ofcom ICU F1.6 / F2.2 and the ICO Children's Code standard 10 — see
--     docs/country-teen-rules.md.)
--
-- Changes:
--   1. The UK's teen_no_location switch goes off (the switch stays for any country that needs it).
--   2. An under-18's post may be linked to its place (the posts_minor_venue_gate trigger goes).
-- ============================================================================

update public.country_rules set teen_no_location = false where code = 'GB';

drop trigger posts_minor_venue_gate on public.posts;
drop function public.tg_posts_minor_venue_gate();
