-- Jotti: let a student ask for their own access level on a page (task 8)
--
-- The attachment service checks authorization on the page before it looks for
-- any attachment (R4.6, R4.8): a caller with no access gets "not authorized"
-- whether or not the attachment exists. The page-level answer comes from the
-- same access_level() resolution that Row Level Security uses, bound to the
-- caller's own id.

create or replace function public.my_page_access(p_page_id uuid) returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.current_access_level('page', p_page_id);
$$;

revoke all on function public.my_page_access(uuid) from public, anon;
grant execute on function public.my_page_access(uuid) to authenticated;
