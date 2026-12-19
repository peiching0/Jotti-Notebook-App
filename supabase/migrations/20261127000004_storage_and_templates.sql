-- Jotti: attachment storage and template seed data (task 3.4)

-- ---------------------------------------------------------------------------
-- Attachments bucket (R4)
-- ---------------------------------------------------------------------------
-- Object names are "<page_id>/<attachment_id>-<filename>". Access is derived
-- from the page in the first path segment, so the same ownership/share rules
-- that protect pages protect their files:
--   read   : owner, edit and view recipients
--   write  : owner and edit recipients
-- The bucket is private; downloads use signed URLs or authenticated reads.

insert into storage.buckets (id, name, public, file_size_limit)
values ('attachments', 'attachments', false, 26214400)
on conflict (id) do update
  set public = false,
      file_size_limit = 26214400;

-- Returns the page id encoded in an object name, or null if the first segment
-- is not a uuid (such objects are denied).
create or replace function public.attachment_page_id(p_name text) returns uuid
language plpgsql
immutable
as $$
begin
  return split_part(p_name, '/', 1)::uuid;
exception
  when invalid_text_representation then
    return null;
end;
$$;

create policy attachments_objects_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'attachments'
    and public.current_access_level('page', public.attachment_page_id(name))
      in ('owner', 'edit', 'view')
  );

create policy attachments_objects_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'attachments'
    and public.current_access_level('page', public.attachment_page_id(name))
      in ('owner', 'edit')
  );

create policy attachments_objects_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'attachments'
    and public.current_access_level('page', public.attachment_page_id(name))
      in ('owner', 'edit')
  )
  with check (
    bucket_id = 'attachments'
    and public.current_access_level('page', public.attachment_page_id(name))
      in ('owner', 'edit')
  );

create policy attachments_objects_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'attachments'
    and public.current_access_level('page', public.attachment_page_id(name))
      in ('owner', 'edit')
  );

-- ---------------------------------------------------------------------------
-- Templates (R16.1)
-- ---------------------------------------------------------------------------
-- Each template is a ProseMirror-style document: a level-2 heading per section
-- followed by an empty paragraph the student fills in. Copying structure_doc
-- verbatim into pages.content_doc is what createFromTemplate does (R16.3).

create or replace function public._template_doc(p_headings text[]) returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'type', 'doc',
    'content', coalesce(jsonb_agg(node order by ord, sub), '[]'::jsonb)
  )
  from (
    select h.ord, 1 as sub,
           jsonb_build_object(
             'type', 'heading',
             'attrs', jsonb_build_object('level', 2),
             'content', jsonb_build_array(
               jsonb_build_object('type', 'text', 'text', h.title)
             )
           ) as node
      from unnest(p_headings) with ordinality as h(title, ord)
    union all
    select h.ord, 2, jsonb_build_object('type', 'paragraph')
      from unnest(p_headings) with ordinality as h(title, ord)
  ) as nodes;
$$;

insert into public.templates (name, sort_order, structure_doc) values
  ('Lecture Notes', 1, public._template_doc(array[
    'Course and Date', 'Key Concepts', 'Detailed Notes', 'Examples',
    'Questions', 'Summary'])),
  ('Chapter Summaries', 2, public._template_doc(array[
    'Chapter Title', 'Main Ideas', 'Key Terms', 'Summary',
    'Review Questions'])),
  ('Reading Notes', 3, public._template_doc(array[
    'Source', 'Main Argument', 'Key Quotes', 'My Reactions', 'Questions'])),
  ('Research Notes', 4, public._template_doc(array[
    'Research Question', 'Sources', 'Findings', 'Analysis', 'Next Steps'])),
  ('Assignment Notes', 5, public._template_doc(array[
    'Assignment Overview', 'Requirements', 'Due Date', 'Plan', 'Progress',
    'Resources'])),
  ('Group Project Notes', 6, public._template_doc(array[
    'Project Goal', 'Team Members', 'Responsibilities', 'Timeline',
    'Meeting Notes', 'Open Issues'])),
  ('Meeting Notes', 7, public._template_doc(array[
    'Date and Attendees', 'Agenda', 'Discussion', 'Decisions',
    'Action Items'])),
  ('Revision Notes', 8, public._template_doc(array[
    'Topic', 'Key Points', 'Formulas and Definitions', 'Common Mistakes',
    'Practice Questions'])),
  ('Exam Preparation Notes', 9, public._template_doc(array[
    'Exam Details', 'Topics to Cover', 'Study Schedule',
    'Key Formulas and Facts', 'Practice Questions', 'Weak Areas'])),
  ('AI Reading Analysis', 10, public._template_doc(array[
    'Reading', 'AI Summary', 'Key Themes', 'Critical Questions',
    'My Takeaways']))
on conflict (name) do update
  set structure_doc = excluded.structure_doc,
      sort_order = excluded.sort_order;

drop function public._template_doc(text[]);
