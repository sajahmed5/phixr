-- joinphixr.com waitlist (29 Nov): the landing page's "Join the waitlist" form.
--
-- Signed-out visitors call join_waitlist(email) with the public anon key. The table
-- itself has no policies, so nobody can read or list it through the API; only the
-- dashboard / service role can (to email everyone at launch).
--
-- Joining twice is not an error and doesn't reveal whether an email was already on
-- the list. A crude global brake stops a script filling the table.

create table if not exists public.waitlist (
  id bigint generated always as identity primary key,
  email text not null,
  source text,
  created_at timestamptz not null default now(),
  notified_at timestamptz
);

create unique index if not exists waitlist_email_key on public.waitlist (lower(email));

alter table public.waitlist enable row level security;

comment on table public.waitlist is
  'joinphixr.com launch waitlist. Written only via join_waitlist(); notified_at set when the launch email goes out.';

create or replace function public.join_waitlist(_email text, _source text default null)
returns boolean
language plpgsql
volatile security definer
set search_path to ''
as $fn$
declare
  _clean text := lower(btrim(coalesce(_email, '')));
begin
  if length(_clean) > 254 or _clean !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Please enter a valid email address.' using errcode = '22023';
  end if;

  if (select count(*) from public.waitlist where created_at > now() - interval '1 minute') >= 30 then
    raise exception 'Lots of people are signing up right now. Please try again in a minute.' using errcode = '54000';
  end if;

  insert into public.waitlist (email, source)
  values (_clean, left(nullif(btrim(coalesce(_source, '')), ''), 40))
  on conflict ((lower(email))) do nothing;

  return true;
end;
$fn$;

revoke all on function public.join_waitlist(text, text) from public;
grant execute on function public.join_waitlist(text, text) to anon, authenticated, service_role;
