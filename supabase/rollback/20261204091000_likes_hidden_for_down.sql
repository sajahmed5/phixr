-- Rollback for 20261204091000_likes_hidden_for.
-- The "Find people to follow" pictures go back to showing no like counts (app side).

drop function if exists public.likes_hidden_for(uuid[]);
