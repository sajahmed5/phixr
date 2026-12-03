-- Rollback for 20261202100000_private_means_followers.
-- Private accounts can again save "Everyone" posts, and going private no longer turns
-- "Everyone" posts into "Followers" by itself (the app would need its old
-- "make them private too?" question back).
-- Posts already turned to "Followers" stay that way — the safe side. Their owners can bring
-- them back by going public and accepting the offer, as the memory rows are kept.

drop trigger profiles_went_private on public.profiles;
drop function public.tg_profiles_went_private();
drop trigger posts_private_account on public.posts;
drop function public.tg_posts_private_account();
