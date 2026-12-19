-- Jotti: publish page changes over Supabase Realtime (task 7.5, R9.6)
--
-- An update made on one device is pushed to the student's other open sessions
-- through Realtime "postgres_changes". Realtime evaluates Row Level Security
-- for each subscriber, so a student only receives changes to pages they can
-- read. Clients use the event only as a signal (the new `version`) and fetch
-- the content through the normal, RLS-checked path.
--
-- The publication exists on Supabase but not in the plain PostgreSQL used by
-- the test harness, so this is a no-op there.

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1
         from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = 'pages'
     ) then
    alter publication supabase_realtime add table public.pages;
  end if;
end;
$$;
