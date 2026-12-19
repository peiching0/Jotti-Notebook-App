-- Jotti: pages.version tracks content changes only (task 7, R9.7)
--
-- The version is the optimistic-concurrency token for page content: a save
-- carries the version it was based on and is refused if the page has moved on.
-- Bumping it for pin, favorite or title changes made a student's own earlier
-- change look like a conflicting edit from another device, so only a change to
-- content_doc advances it. last_edited_at still follows title, description and
-- content changes (R14.5).

create or replace function public.touch_page() returns trigger
language plpgsql
as $$
begin
  new.created_at := old.created_at;

  if new.content_doc is distinct from old.content_doc then
    new.version := old.version + 1;
  else
    new.version := old.version;
  end if;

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
