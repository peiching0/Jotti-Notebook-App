-- Jotti: privileges and Row Level Security (task 3.3)
--
-- RLS is the authorization backbone. A denied operation either raises an
-- error (INSERT / WITH CHECK failures) or matches zero rows (SELECT, UPDATE,
-- DELETE), leaving data unchanged.
--
-- Rules
--   * Owner: full CRUD on owned rows.
--   * View recipient: SELECT on the shared item and everything inside it.
--   * Edit recipient: additionally INSERT / UPDATE / DELETE on contained
--     items, but never DELETE of a top-level shared item, and never any
--     write to shares (re-share / revoke are owner-only).
--   * Everything else is denied by default.
--
-- Any table added by a later migration must enable RLS and be granted
-- explicitly; this migration revokes the Supabase default grants.

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

revoke all on all tables in schema public from anon;
revoke all on all tables in schema public from authenticated;

grant select, insert, update, delete on
  public.notebooks,
  public.sections,
  public.pages,
  public.checklist_items,
  public.attachments,
  public.tasks,
  public.events,
  public.tags,
  public.tag_associations,
  public.shares,
  public.subjects,
  public.decks,
  public.flashcards,
  public.review_marks,
  public.reminders,
  public.study_plan_items,
  public.exam_countdowns,
  public.goals
to authenticated;

-- Profiles are created by trigger. Students may read their own row and edit
-- only the personalization columns, so email cannot be spoofed.
grant select on public.profiles to authenticated;
grant update (display_name, profile_details) on public.profiles to authenticated;

-- Templates are read-only reference data.
grant select on public.templates to authenticated;

-- login_attempts: server (service role) only. No grants for anon/authenticated.

alter table public.profiles enable row level security;
alter table public.login_attempts enable row level security;
alter table public.notebooks enable row level security;
alter table public.sections enable row level security;
alter table public.pages enable row level security;
alter table public.checklist_items enable row level security;
alter table public.attachments enable row level security;
alter table public.tasks enable row level security;
alter table public.events enable row level security;
alter table public.tags enable row level security;
alter table public.tag_associations enable row level security;
alter table public.shares enable row level security;
alter table public.subjects enable row level security;
alter table public.decks enable row level security;
alter table public.flashcards enable row level security;
alter table public.review_marks enable row level security;
alter table public.reminders enable row level security;
alter table public.study_plan_items enable row level security;
alter table public.exam_countdowns enable row level security;
alter table public.goals enable row level security;
alter table public.templates enable row level security;

-- ---------------------------------------------------------------------------
-- Profiles and templates
-- ---------------------------------------------------------------------------

create policy profiles_select_own on public.profiles
  for select to authenticated
  using (id = (select auth.uid()));

create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create policy templates_select_all on public.templates
  for select to authenticated
  using (true);

-- ---------------------------------------------------------------------------
-- Owner-only tables (R5.7, R6.7, R7.2, R12.6, R13.3, R17.10, R19.11, R20.9)
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array[
    'tasks', 'events', 'tags', 'tag_associations', 'subjects', 'decks',
    'flashcards', 'review_marks', 'reminders', 'study_plan_items',
    'exam_countdowns', 'goals'
  ] loop
    execute format(
      'create policy %I on public.%I for all to authenticated '
      'using (owner_id = (select auth.uid())) '
      'with check (owner_id = (select auth.uid()))',
      t || '_owner_all', t
    );
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Notebooks (R2, R10)
-- ---------------------------------------------------------------------------

create policy notebooks_select on public.notebooks
  for select to authenticated
  using (
    owner_id = (select auth.uid())
    or public.current_access_level('notebook', id) in ('edit', 'view')
  );

create policy notebooks_insert on public.notebooks
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy notebooks_update on public.notebooks
  for update to authenticated
  using (public.current_access_level('notebook', id) in ('owner', 'edit'))
  with check (public.current_access_level('notebook', id) in ('owner', 'edit'));

-- Only the owner deletes a notebook; an edit recipient never deletes the
-- top-level shared item (R10.8).
create policy notebooks_delete on public.notebooks
  for delete to authenticated
  using (owner_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Sections
-- ---------------------------------------------------------------------------

-- SELECT resolves access through the parent (notebook_id) rather than the
-- row's own id. A STABLE function cannot see a row inserted by the same
-- statement, so an id-based check would make INSERT ... RETURNING fail for an
-- edit recipient. Access is identical either way: a section inherits its
-- notebook's share.
create policy sections_select on public.sections
  for select to authenticated
  using (
    owner_id = (select auth.uid())
    or public.current_access_level('notebook', notebook_id) in ('edit', 'view')
  );

create policy sections_insert on public.sections
  for insert to authenticated
  with check (public.current_access_level('notebook', notebook_id) in ('owner', 'edit'));

create policy sections_update on public.sections
  for update to authenticated
  using (public.current_access_level('section', id) in ('owner', 'edit'))
  with check (public.current_access_level('notebook', notebook_id) in ('owner', 'edit'));

-- Sections are never a share's top-level item, so edit recipients may delete
-- them (R10.8: "deleting items contained within the shared item").
create policy sections_delete on public.sections
  for delete to authenticated
  using (public.current_access_level('section', id) in ('owner', 'edit'));

-- ---------------------------------------------------------------------------
-- Pages
-- ---------------------------------------------------------------------------

-- As with sections, the section-based check does not depend on the row itself,
-- so INSERT ... RETURNING works for edit recipients. The page-based check
-- covers a page shared on its own.
create policy pages_select on public.pages
  for select to authenticated
  using (
    owner_id = (select auth.uid())
    or public.current_access_level('section', section_id) in ('edit', 'view')
    or public.current_access_level('page', id) in ('edit', 'view')
  );

create policy pages_insert on public.pages
  for insert to authenticated
  with check (public.current_access_level('section', section_id) in ('owner', 'edit'));

-- Moving a page to another section is additionally checked by the
-- pages_b_check_move trigger.
create policy pages_update on public.pages
  for update to authenticated
  using (public.current_access_level('page', id) in ('owner', 'edit'))
  with check (public.current_access_level('page', id) in ('owner', 'edit'));

-- An edit recipient may delete pages inside a shared notebook, but not a page
-- that is itself the top-level item of one of their shares.
create policy pages_delete on public.pages
  for delete to authenticated
  using (
    owner_id = (select auth.uid())
    or (
      public.current_access_level('page', id) = 'edit'
      and not public.is_share_target_for_caller('page', id)
    )
  );

-- ---------------------------------------------------------------------------
-- Page children: checklist items and attachments (R4.6, R15.11)
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array['checklist_items', 'attachments'] loop
    execute format(
      'create policy %I on public.%I for select to authenticated '
      'using (owner_id = (select auth.uid()) '
      'or public.current_access_level(''page'', page_id) in (''edit'', ''view''))',
      t || '_select', t
    );
    execute format(
      'create policy %I on public.%I for insert to authenticated '
      'with check (public.current_access_level(''page'', page_id) in (''owner'', ''edit''))',
      t || '_insert', t
    );
    execute format(
      'create policy %I on public.%I for update to authenticated '
      'using (public.current_access_level(''page'', page_id) in (''owner'', ''edit'')) '
      'with check (public.current_access_level(''page'', page_id) in (''owner'', ''edit''))',
      t || '_update', t
    );
    execute format(
      'create policy %I on public.%I for delete to authenticated '
      'using (public.current_access_level(''page'', page_id) in (''owner'', ''edit''))',
      t || '_delete', t
    );
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Shares (R10.1-R10.6): writable by the item's owner only
-- ---------------------------------------------------------------------------

create policy shares_select on public.shares
  for select to authenticated
  using (
    owner_id = (select auth.uid())
    or recipient_id = (select auth.uid())
  );

create policy shares_insert on public.shares
  for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    and recipient_id <> owner_id
    and public.current_access_level(item_type, item_id) = 'owner'
  );

create policy shares_update on public.shares
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (
    owner_id = (select auth.uid())
    and recipient_id <> owner_id
    and public.current_access_level(item_type, item_id) = 'owner'
  );

create policy shares_delete on public.shares
  for delete to authenticated
  using (owner_id = (select auth.uid()));
