-- Jotti: access resolution, integrity triggers, sharing helpers (tasks 3.1, 3.2)
--
-- access_level(item_type, item_id, user) resolves owner | edit | view | none:
-- ownership first, then a matching share, with ancestor inheritance
-- (notebook -> section -> page). RLS policies call current_access_level(),
-- which binds the user to auth.uid().

-- ---------------------------------------------------------------------------
-- Access resolution (R10.1, R10.6-R10.9)
-- ---------------------------------------------------------------------------

create or replace function public.access_level(
  p_item_type text,
  p_item_id uuid,
  p_user uuid
) returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner uuid;
  v_notebook_id uuid;
  v_page_id uuid;
  v_level text;
begin
  if p_user is null or p_item_id is null then
    return 'none';
  end if;

  if p_item_type = 'notebook' then
    select n.owner_id, n.id
      into v_owner, v_notebook_id
      from notebooks n
     where n.id = p_item_id;
  elsif p_item_type = 'section' then
    select s.owner_id, s.notebook_id
      into v_owner, v_notebook_id
      from sections s
     where s.id = p_item_id;
  elsif p_item_type = 'page' then
    select p.owner_id, s.notebook_id, p.id
      into v_owner, v_notebook_id, v_page_id
      from pages p
      join sections s on s.id = p.section_id
     where p.id = p_item_id;
  else
    return 'none';
  end if;

  if not found then
    return 'none';
  end if;

  if v_owner = p_user then
    return 'owner';
  end if;

  -- A page inherits a notebook share; a section inherits its notebook's share.
  -- When both a notebook share and a page share apply, the stronger one wins.
  select case
           when count(*) = 0 then 'none'
           when bool_or(sh.access_level = 'edit') then 'edit'
           else 'view'
         end
    into v_level
    from shares sh
   where sh.recipient_id = p_user
     and (
       (sh.item_type = 'notebook' and sh.item_id = v_notebook_id)
       or (sh.item_type = 'page' and sh.item_id = v_page_id)
     );

  return v_level;
end;
$$;

-- Policies use this variant so a caller can only ask about themselves.
create or replace function public.current_access_level(
  p_item_type text,
  p_item_id uuid
) returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.access_level(p_item_type, p_item_id, auth.uid());
$$;

-- True when the caller holds a share whose top-level item is exactly this one.
-- Edit recipients may not delete such an item (R10.8).
create or replace function public.is_share_target_for_caller(
  p_item_type text,
  p_item_id uuid
) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from shares sh
     where sh.recipient_id = auth.uid()
       and sh.item_type = p_item_type
       and sh.item_id = p_item_id
  );
$$;

revoke all on function public.access_level(text, uuid, uuid) from public, anon, authenticated;
revoke all on function public.current_access_level(text, uuid) from public, anon;
revoke all on function public.is_share_target_for_caller(text, uuid) from public, anon;
grant execute on function public.current_access_level(text, uuid) to authenticated;
grant execute on function public.is_share_target_for_caller(text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Profile creation on sign-up (R1.1)
-- ---------------------------------------------------------------------------

create or replace function public.handle_new_user() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_name text;
begin
  v_name := left(
    btrim(coalesce(
      nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''),
      split_part(new.email, '@', 1),
      ''
    )),
    100
  );
  if char_length(btrim(v_name)) = 0 then
    v_name := 'Student';
  end if;

  insert into public.profiles (id, email, display_name)
  values (new.id, lower(new.email), v_name);
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Denormalized owner_id comes from the parent (design: "Ownership columns")
-- ---------------------------------------------------------------------------
-- An edit recipient who creates a section or page inside a shared notebook
-- creates it for the notebook's owner. The trigger always recomputes owner_id
-- from the parent, so a client can neither set nor change it. Moving a child
-- to a parent with a different owner is refused.

create or replace function public.set_owner_from_parent() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner uuid;
begin
  if tg_table_name = 'sections' then
    select owner_id into v_owner from notebooks where id = new.notebook_id;
  elsif tg_table_name = 'pages' then
    select owner_id into v_owner from sections where id = new.section_id;
  elsif tg_table_name in ('attachments', 'checklist_items') then
    select owner_id into v_owner from pages where id = new.page_id;
  end if;

  if v_owner is null then
    raise exception 'parent of % not found', tg_table_name
      using errcode = '23503';
  end if;

  if tg_op = 'UPDATE' and v_owner is distinct from old.owner_id then
    raise exception 'cannot move % to a different owner', tg_table_name
      using errcode = '42501';
  end if;

  new.owner_id := v_owner;
  return new;
end;
$$;

revoke all on function public.set_owner_from_parent() from public, anon, authenticated;

create trigger sections_set_owner
  before insert or update on public.sections
  for each row execute function public.set_owner_from_parent();

create trigger pages_a_set_owner
  before insert or update on public.pages
  for each row execute function public.set_owner_from_parent();

create trigger attachments_set_owner
  before insert or update on public.attachments
  for each row execute function public.set_owner_from_parent();

create trigger checklist_items_set_owner
  before insert or update on public.checklist_items
  for each row execute function public.set_owner_from_parent();

-- Ownership of a notebook never changes. Without this an edit recipient could
-- pass the UPDATE policy and rewrite owner_id.
create or replace function public.prevent_owner_change() returns trigger
language plpgsql
as $$
begin
  if new.owner_id is distinct from old.owner_id then
    raise exception 'owner_id is immutable on %', tg_table_name
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger notebooks_owner_immutable
  before update on public.notebooks
  for each row execute function public.prevent_owner_change();

-- Moving a page needs edit access to the destination section as well
-- (R2.6, R10.8). Skipped when there is no end-user context (service role).
create or replace function public.check_page_move() returns trigger
language plpgsql
as $$
begin
  if new.section_id is distinct from old.section_id
     and auth.uid() is not null
     and public.current_access_level('section', new.section_id) not in ('owner', 'edit') then
    raise exception 'target section is not accessible'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger pages_b_check_move
  before update on public.pages
  for each row execute function public.check_page_move();

-- Version and last-edited bookkeeping for conflict detection (R9.7, R14.5).
create or replace function public.touch_page() returns trigger
language plpgsql
as $$
begin
  new.version := old.version + 1;
  new.created_at := old.created_at;
  if new.title is distinct from old.title
     or new.description is distinct from old.description
     or new.content_doc is distinct from old.content_doc then
    new.last_edited_at := now();
  else
    new.last_edited_at := old.last_edited_at;
  end if;
  return new;
end;
$$;

create trigger pages_c_touch
  before update on public.pages
  for each row execute function public.touch_page();

-- ---------------------------------------------------------------------------
-- Polymorphic references: target must exist and be owned by the same student
-- (R7.2, R13.3), and dependent rows go away with their target.
-- ---------------------------------------------------------------------------

create or replace function public.check_target_owner() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner uuid;
begin
  case new.target_type
    when 'page' then select owner_id into v_owner from pages where id = new.target_id;
    when 'task' then select owner_id into v_owner from tasks where id = new.target_id;
    when 'event' then select owner_id into v_owner from events where id = new.target_id;
    when 'goal' then select owner_id into v_owner from goals where id = new.target_id;
    else v_owner := null;
  end case;

  if v_owner is null or v_owner <> new.owner_id then
    raise exception '% target not found', new.target_type
      using errcode = '23503';
  end if;
  return new;
end;
$$;

revoke all on function public.check_target_owner() from public, anon, authenticated;

create trigger tag_associations_check_target
  before insert or update of target_type, target_id, owner_id on public.tag_associations
  for each row execute function public.check_target_owner();

create trigger reminders_check_target
  before insert or update of target_type, target_id, owner_id on public.reminders
  for each row execute function public.check_target_owner();

create or replace function public.purge_target_refs() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_type text := tg_argv[0];
begin
  if v_type in ('page', 'task', 'event') then
    delete from tag_associations where target_type = v_type and target_id = old.id;
  end if;
  if v_type in ('task', 'event', 'goal') then
    delete from reminders where target_type = v_type and target_id = old.id;
  end if;
  if v_type in ('notebook', 'page') then
    delete from shares where item_type = v_type and item_id = old.id;
  end if;
  return old;
end;
$$;

revoke all on function public.purge_target_refs() from public, anon, authenticated;

create trigger notebooks_purge_refs
  after delete on public.notebooks
  for each row execute function public.purge_target_refs('notebook');

create trigger pages_purge_refs
  after delete on public.pages
  for each row execute function public.purge_target_refs('page');

create trigger tasks_purge_refs
  after delete on public.tasks
  for each row execute function public.purge_target_refs('task');

create trigger events_purge_refs
  after delete on public.events
  for each row execute function public.purge_target_refs('event');

create trigger goals_purge_refs
  after delete on public.goals
  for each row execute function public.purge_target_refs('goal');

-- ---------------------------------------------------------------------------
-- Sharing helpers (R10.2, R10.5)
-- ---------------------------------------------------------------------------

-- Resolves a registered email to a profile id. R10.2 requires telling the
-- sharer when no account exists, so this intentionally reveals existence to
-- signed-in students.
create or replace function public.find_profile_id_by_email(p_email text) returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select id
    from profiles
   where lower(email) = lower(btrim(p_email))
   limit 1;
$$;

-- Lists recipients of an item for its owner only (R10.5).
create or replace function public.share_recipients(p_item_type text, p_item_id uuid)
returns table (
  share_id uuid,
  recipient_id uuid,
  email text,
  display_name text,
  access_level text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select sh.id, sh.recipient_id, pr.email, pr.display_name, sh.access_level
    from shares sh
    join profiles pr on pr.id = sh.recipient_id
   where sh.owner_id = auth.uid()
     and sh.item_type = p_item_type
     and sh.item_id = p_item_id
   order by sh.created_at;
$$;

revoke all on function public.find_profile_id_by_email(text) from public, anon;
revoke all on function public.share_recipients(text, uuid) from public, anon;
grant execute on function public.find_profile_id_by_email(text) to authenticated;
grant execute on function public.share_recipients(text, uuid) to authenticated;
