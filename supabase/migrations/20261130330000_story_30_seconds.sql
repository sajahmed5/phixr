-- Stories: videos up to 30 seconds (Saj, 30 November 2026; was 15).
do $$
declare f record; _def text; _new text; _n integer := 0;
begin
  for f in select p.oid::regprocedure as fn from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname = 'create_story' loop
    _def := pg_get_functiondef(f.fn);
    _new := replace(_def, '> 15.5', '> 30.5');
    if _new <> _def then
      execute _new;
      _n := _n + 1;
    end if;
  end loop;
  if _n <> 1 then raise exception 'create_story is not as expected (%)', _n; end if;
end $$;
