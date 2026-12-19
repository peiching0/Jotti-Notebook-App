-- Jotti: in-app notifications (R13.6, R13.8)
--
-- Rows are inserted only by the reminder dispatch worker, which runs with the
-- service role and bypasses RLS. Students can read their own notifications,
-- mark them read (the only writable column) and delete them. They cannot
-- insert. Anonymous users get nothing.

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null
    references public.profiles (id) on delete cascade,
  reminder_id uuid
    references public.reminders (id) on delete set null,
  title text not null,
  body text not null default '',
  created_at timestamptz not null default now(),
  read_at timestamptz,
  constraint notifications_title_length check (char_length(btrim(title)) between 1 and 200),
  constraint notifications_body_length check (char_length(body) <= 1000)
);

create index notifications_owner_created_idx
  on public.notifications (owner_id, created_at desc);

-- One reminder produces at most one notification, so a retried dispatch is idempotent.
create unique index notifications_reminder_key
  on public.notifications (reminder_id)
  where reminder_id is not null;

-- Privileges: explicit. Supabase's default privileges grant every new table to
-- anon and authenticated, so strip them first.
revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
grant delete on public.notifications to authenticated;

alter table public.notifications enable row level security;

create policy notifications_select_own on public.notifications
  for select to authenticated
  using (owner_id = (select auth.uid()));

create policy notifications_update_own on public.notifications
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy notifications_delete_own on public.notifications
  for delete to authenticated
  using (owner_id = (select auth.uid()));

-- No INSERT policy and no INSERT grant: only the service role inserts.
