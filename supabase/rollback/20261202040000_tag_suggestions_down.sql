-- Rollback for 20261202040000_tag_suggestions.
-- Removes the list of people to tag. The app then shows no suggestions after "@"
-- (typing a handle by hand still tags them).

drop function if exists public.tag_suggestions(text, uuid, integer);
