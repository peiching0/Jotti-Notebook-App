-- Jotti: core schema (task 3.1)
--
-- Tables, foreign keys and CHECK/length constraints for every entity in the
-- design's ER diagram. Constraints mirror the requirements so the database is
-- the backstop behind application-level validation.
--
-- Conventions
--   * Every user-owned table carries owner_id. Tables a student creates
--     directly default owner_id to auth.uid(). Child tables whose parent can be
--     shared (sections, pages, checklist_items, attachments) get owner_id from
--     their parent via trigger (see 20261127000002_access_control.sql), so
--     content created by an edit recipient still belongs to the item's owner.
--   * "Trimmed length" checks use char_length(btrim(col)). The application
--     stores the trimmed value; the constraint is the backstop.
--   * Row Level Security is enabled in 20261127000003_rls_policies.sql.

-- ---------------------------------------------------------------------------
-- Profiles and login tracking (R1, R21)
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  display_name text not null,
  profile_details text not null default '',
  created_at timestamptz not null default now(),
  constraint profiles_email_length check (char_length(email) between 1 and 254),
  constraint profiles_display_name_length
    check (char_length(btrim(display_name)) between 1 and 100),
  constraint profiles_details_length
    check (char_length(btrim(profile_details)) <= 500)
);

create unique index profiles_email_lower_key on public.profiles (lower(email));

-- Failed/successful sign-in attempts used for lockout (5 failures / 15 min).
-- Written and read only by the server (service role); no client policies.
create table public.login_attempts (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  success boolean not null,
  attempted_at timestamptz not null default now(),
  constraint login_attempts_email_lowercase check (email = lower(email))
);

create index login_attempts_email_time_idx
  on public.login_attempts (email, attempted_at desc);

-- ---------------------------------------------------------------------------
-- Subjects (R17). Created before pages, which reference them.
-- ---------------------------------------------------------------------------

create table public.subjects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  name text not null,
  color text not null,
  description text not null default '',
  created_at timestamptz not null default now(),
  constraint subjects_name_length check (char_length(btrim(name)) between 1 and 100),
  constraint subjects_color_format check (color ~ '^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$'),
  constraint subjects_description_length check (char_length(btrim(description)) <= 500),
  -- Lets child tables reference (id, owner_id) so a page can only point at a
  -- subject owned by the page's owner.
  constraint subjects_id_owner_key unique (id, owner_id)
);

create index subjects_owner_idx on public.subjects (owner_id);

-- ---------------------------------------------------------------------------
-- Organization hierarchy: notebooks > sections > pages (R2, R15)
-- ---------------------------------------------------------------------------

create table public.notebooks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  constraint notebooks_name_length check (char_length(btrim(name)) between 1 and 100),
  -- R2.10: case-sensitive sibling uniqueness (default text comparison).
  constraint notebooks_owner_name_key unique (owner_id, name)
);

create table public.sections (
  id uuid primary key default gen_random_uuid(),
  notebook_id uuid not null references public.notebooks (id) on delete cascade,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  constraint sections_name_length check (char_length(btrim(name)) between 1 and 100),
  constraint sections_notebook_name_key unique (notebook_id, name)
);

create index sections_owner_idx on public.sections (owner_id);

create table public.pages (
  id uuid primary key default gen_random_uuid(),
  section_id uuid not null references public.sections (id) on delete cascade,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  subject_id uuid,
  title text not null,
  description text not null default '',
  -- ProseMirror-style document tree; see design "Data Models".
  content_doc jsonb not null default '{"type":"doc","content":[]}'::jsonb,
  pinned boolean not null default false,
  favorite boolean not null default false,
  created_at timestamptz not null default now(),
  last_edited_at timestamptz not null default now(),
  -- Bumped on every update; writers send the version they read (R9.7).
  version bigint not null default 1,
  constraint pages_title_length check (char_length(btrim(title)) between 1 and 100),
  constraint pages_description_length check (char_length(btrim(description)) <= 500),
  constraint pages_content_doc_is_object check (jsonb_typeof(content_doc) = 'object'),
  constraint pages_section_title_key unique (section_id, title),
  -- R17.9: deleting a subject clears only subject_id and keeps the page.
  constraint pages_subject_fk foreign key (subject_id, owner_id)
    references public.subjects (id, owner_id) on delete set null (subject_id)
);

create index pages_owner_edited_idx on public.pages (owner_id, last_edited_at desc);
create index pages_subject_idx on public.pages (subject_id) where subject_id is not null;

create table public.checklist_items (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references public.pages (id) on delete cascade,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  label text not null,
  completed boolean not null default false,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  constraint checklist_items_label_length check (char_length(btrim(label)) between 1 and 500)
);

create index checklist_items_page_idx on public.checklist_items (page_id, position);

-- ---------------------------------------------------------------------------
-- Attachments (R4). Metadata only; bytes live in Storage.
-- ---------------------------------------------------------------------------

create table public.attachments (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references public.pages (id) on delete cascade,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  filename text not null,
  storage_path text not null unique,
  size_bytes bigint not null,
  content_type text not null default 'application/octet-stream',
  created_at timestamptz not null default now(),
  constraint attachments_filename_length check (char_length(btrim(filename)) between 1 and 255),
  -- R4.1-R4.4: more than 0 bytes and at most 25 MB.
  constraint attachments_size_range check (size_bytes > 0 and size_bytes <= 26214400)
);

create index attachments_page_idx on public.attachments (page_id);

-- ---------------------------------------------------------------------------
-- Tasks and events (R5, R6, R19.4)
-- ---------------------------------------------------------------------------

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  title text not null,
  completed boolean not null default false,
  due_date date,
  priority text,
  created_at timestamptz not null default now(),
  constraint tasks_title_length check (char_length(btrim(title)) between 1 and 200),
  constraint tasks_priority_enum check (priority is null or priority in ('Low', 'Medium', 'High'))
);

create index tasks_owner_due_idx on public.tasks (owner_id, due_date);

create table public.events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  title text not null,
  start_time timestamptz not null,
  end_time timestamptz not null,
  created_at timestamptz not null default now(),
  constraint events_title_length check (char_length(btrim(title)) between 1 and 200),
  -- R6.2: end time on or after start time.
  constraint events_time_order check (end_time >= start_time)
);

create index events_owner_start_idx on public.events (owner_id, start_time);

-- ---------------------------------------------------------------------------
-- Tags (R7)
-- ---------------------------------------------------------------------------

create table public.tags (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  constraint tags_name_length check (char_length(btrim(name)) between 1 and 50),
  constraint tags_id_owner_key unique (id, owner_id)
);

-- R7.3: case-insensitive uniqueness per owner.
create unique index tags_owner_lower_name_key on public.tags (owner_id, lower(name));

create table public.tag_associations (
  id uuid primary key default gen_random_uuid(),
  tag_id uuid not null,
  owner_id uuid not null default auth.uid(),
  target_type text not null,
  target_id uuid not null,
  created_at timestamptz not null default now(),
  constraint tag_associations_target_type check (target_type in ('page', 'task', 'event')),
  -- The tag and the association share an owner.
  constraint tag_associations_tag_fk foreign key (tag_id, owner_id)
    references public.tags (id, owner_id) on delete cascade,
  constraint tag_associations_unique unique (tag_id, target_type, target_id)
);

create index tag_associations_target_idx
  on public.tag_associations (target_type, target_id);

-- ---------------------------------------------------------------------------
-- Shares (R10)
-- ---------------------------------------------------------------------------

create table public.shares (
  id uuid primary key default gen_random_uuid(),
  item_type text not null,
  item_id uuid not null,
  owner_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  access_level text not null,
  created_at timestamptz not null default now(),
  constraint shares_item_type check (item_type in ('notebook', 'page')),
  constraint shares_access_level check (access_level in ('view', 'edit')),
  -- R10.3: a student cannot share with themselves.
  constraint shares_not_self check (owner_id <> recipient_id),
  constraint shares_item_recipient_key unique (item_type, item_id, recipient_id)
);

create index shares_recipient_idx on public.shares (recipient_id);
create index shares_item_idx on public.shares (item_type, item_id);

-- ---------------------------------------------------------------------------
-- Flashcards and study (R12)
-- ---------------------------------------------------------------------------

create table public.decks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  constraint decks_name_length check (char_length(btrim(name)) between 1 and 100),
  constraint decks_id_owner_key unique (id, owner_id)
);

create table public.flashcards (
  id uuid primary key default gen_random_uuid(),
  deck_id uuid not null,
  owner_id uuid not null default auth.uid(),
  front text not null,
  back text not null,
  created_at timestamptz not null default now(),
  constraint flashcards_front_length check (char_length(btrim(front)) between 1 and 1000),
  constraint flashcards_back_length check (char_length(btrim(back)) between 1 and 1000),
  constraint flashcards_deck_fk foreign key (deck_id, owner_id)
    references public.decks (id, owner_id) on delete cascade,
  constraint flashcards_id_owner_key unique (id, owner_id)
);

create index flashcards_deck_idx on public.flashcards (deck_id);

create table public.review_marks (
  id uuid primary key default gen_random_uuid(),
  flashcard_id uuid not null,
  owner_id uuid not null default auth.uid(),
  mark text not null,
  marked_at timestamptz not null default now(),
  constraint review_marks_mark check (mark in ('known', 'needs_review')),
  constraint review_marks_flashcard_fk foreign key (flashcard_id, owner_id)
    references public.flashcards (id, owner_id) on delete cascade
);

create index review_marks_flashcard_idx
  on public.review_marks (flashcard_id, marked_at desc);

-- ---------------------------------------------------------------------------
-- Goals (R20) and reminders (R13)
-- ---------------------------------------------------------------------------

create table public.goals (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  title text not null,
  description text not null default '',
  progress integer not null default 0,
  completed boolean not null default false,
  created_at timestamptz not null default now(),
  constraint goals_title_length check (char_length(btrim(title)) between 1 and 200),
  constraint goals_description_length check (char_length(btrim(description)) <= 1000),
  constraint goals_progress_range check (progress between 0 and 100),
  -- R20.5: every completed goal has progress exactly 100.
  constraint goals_completed_means_full check (not completed or progress = 100)
);

create table public.reminders (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  target_type text not null,
  target_id uuid not null,
  remind_at timestamptz not null,
  -- Minutes before the target's due/start time; null for absolute reminders.
  offset_minutes integer,
  status text not null default 'active',
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  constraint reminders_target_type check (target_type in ('task', 'event', 'goal')),
  constraint reminders_status check (status in ('active', 'delivered', 'failed')),
  constraint reminders_offset_nonnegative check (offset_minutes is null or offset_minutes >= 0),
  constraint reminders_delivered_has_time check (status <> 'delivered' or delivered_at is not null)
);

create index reminders_due_idx on public.reminders (remind_at) where status = 'active';
create index reminders_target_idx on public.reminders (target_type, target_id);

-- ---------------------------------------------------------------------------
-- Templates (R16) and study planner (R19)
-- ---------------------------------------------------------------------------

create table public.templates (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  structure_doc jsonb not null,
  sort_order integer not null default 0,
  constraint templates_structure_is_object check (jsonb_typeof(structure_doc) = 'object')
);

create table public.study_plan_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  subject_id uuid,
  title text not null,
  scheduled_date date not null,
  priority text,
  completed boolean not null default false,
  created_at timestamptz not null default now(),
  constraint study_plan_items_title_length check (char_length(btrim(title)) between 1 and 200),
  constraint study_plan_items_priority_enum
    check (priority is null or priority in ('Low', 'Medium', 'High')),
  constraint study_plan_items_subject_fk foreign key (subject_id, owner_id)
    references public.subjects (id, owner_id) on delete set null (subject_id)
);

create index study_plan_items_owner_date_idx
  on public.study_plan_items (owner_id, scheduled_date);

create table public.exam_countdowns (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  label text not null,
  exam_date date not null,
  created_at timestamptz not null default now(),
  constraint exam_countdowns_label_length check (char_length(btrim(label)) between 1 and 200)
);

create index exam_countdowns_owner_date_idx on public.exam_countdowns (owner_id, exam_date);
