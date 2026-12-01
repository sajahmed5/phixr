-- Smoke test: the migrations produced a sane schema.
-- Run with `supabase test db` against a local stack (`supabase start`).
-- Phase 2 of the launch plan adds the real security-rule tests alongside this file.

begin;

create extension if not exists pgtap with schema extensions;

select plan(13);

-- Core tables from the first migration are present.
select has_table('public', 'profiles', 'profiles table exists');
select has_table('public', 'posts', 'posts table exists');
select has_table('public', 'follows', 'follows table exists');
select has_table('public', 'swipes', 'swipes table exists');
select has_table('public', 'comments', 'comments table exists');
select has_table('public', 'points_ledger', 'points_ledger table exists');

-- Row Level Security is switched on for the tables above.
select ok(relrowsecurity, 'RLS enabled on profiles') from pg_class where oid = 'public.profiles'::regclass;
select ok(relrowsecurity, 'RLS enabled on posts') from pg_class where oid = 'public.posts'::regclass;
select ok(relrowsecurity, 'RLS enabled on follows') from pg_class where oid = 'public.follows'::regclass;
select ok(relrowsecurity, 'RLS enabled on swipes') from pg_class where oid = 'public.swipes'::regclass;
select ok(relrowsecurity, 'RLS enabled on comments') from pg_class where oid = 'public.comments'::regclass;
select ok(relrowsecurity, 'RLS enabled on points_ledger') from pg_class where oid = 'public.points_ledger'::regclass;

-- The deck entry point exists (the app cannot work without it).
select has_function('public', 'get_deck', 'get_deck function exists');

select * from finish();

rollback;
