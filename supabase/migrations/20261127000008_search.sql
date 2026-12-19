-- Jotti: search across a student's own pages, tasks and events (R8)
--
-- Searching text inside the jsonb page content happens here, in the database,
-- so the browser never downloads every page.
--
-- public.search_content(p_query) returns one row per matching item:
--   item_type  'page' | 'task' | 'event'
--   item_id    the item's id
--   title      the item's title
--
-- Semantics (R8.1-R8.5)
--   * The query is trimmed of ASCII whitespace (space, tab, newline, carriage
--     return, form feed, vertical tab). A trimmed length of 0 or more than 200
--     characters returns no rows.
--   * A match is a case-insensitive, plain SUBSTRING test using
--     position(lower(needle) in lower(haystack)) > 0. The query is never a
--     pattern, so %, _ and \ are ordinary characters.
--   * pages: title, description, and the text of the page content. The content
--     text is every {"type":"text","text":"..."} node of content_doc, in
--     document order, joined with a single space. Text nodes carry no block
--     boundaries here, so a separator is the only way to keep a match from
--     running across two paragraphs or list items without any gap; the cost is
--     that a query containing a space can match across two text nodes.
--     tasks: title. events: title.
--   * Only rows the caller OWNS are returned (owner_id = auth.uid()). Row
--     Level Security also lets pages shared with the caller through, and
--     search must exclude those (R8.4).
--   * Order: pages, then tasks, then events; then lower(title) in the C
--     collation (so the order does not depend on the database's locale); then
--     id. At most 200 rows are returned.
--
-- SECURITY INVOKER keeps Row Level Security in force for the caller.
--
-- Text extraction uses jsonb_path_query with a strict path. `strict $.**`
-- visits every node exactly once (lax mode would visit array elements twice),
-- and the filter keeps only objects whose "text" is a string, so malformed
-- content cannot raise an error. Works on PostgreSQL 12+ and in PGlite.

create or replace function public.search_content(p_query text)
returns table (item_type text, item_id uuid, title text)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with q as (
    select lower(btrim(p_query, E' \t\n\r\f\v')) as needle
  ),
  hits as (
    select 0 as type_rank, 'page'::text as kind, p.id as id, p.title as title
    from public.pages p
    cross join q
    where p.owner_id = auth.uid()
      and char_length(q.needle) between 1 and 200
      and (
        position(q.needle in lower(p.title)) > 0
        or position(q.needle in lower(p.description)) > 0
        or position(
             q.needle in lower(coalesce((
               select string_agg(x.node #>> '{}', ' ' order by x.n)
               from jsonb_path_query(
                      p.content_doc,
                      'strict $.** ? (@.type == "text" && @.text.type() == "string").text'
                    ) with ordinality as x(node, n)
             ), ''))
           ) > 0
      )
    union all
    select 1, 'task'::text, t.id, t.title
    from public.tasks t
    cross join q
    where t.owner_id = auth.uid()
      and char_length(q.needle) between 1 and 200
      and position(q.needle in lower(t.title)) > 0
    union all
    select 2, 'event'::text, e.id, e.title
    from public.events e
    cross join q
    where e.owner_id = auth.uid()
      and char_length(q.needle) between 1 and 200
      and position(q.needle in lower(e.title)) > 0
  )
  select h.kind as item_type, h.id as item_id, h.title as title
  from hits h
  order by h.type_rank, lower(h.title) collate "C", h.id
  limit 200;
$$;

-- Functions created here receive default execute privileges for anon and
-- authenticated; take them back explicitly and allow signed-in students only.
revoke all on function public.search_content(text) from public, anon;
grant execute on function public.search_content(text) to authenticated;
