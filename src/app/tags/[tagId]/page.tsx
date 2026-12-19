import Link from "next/link";
import { notFound } from "next/navigation";
import { getTagService } from "@/lib/services/tags";
import type { TaggedItem, TargetType } from "@/lib/services/tags/types";

export const metadata = { title: "Tag · Jotti" };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const GROUPS: { type: TargetType; heading: string }[] = [
  { type: "page", heading: "Pages" },
  { type: "task", heading: "Tasks" },
  { type: "event", heading: "Events" },
];

function itemHref(item: TaggedItem): string {
  switch (item.type) {
    case "page":
      return `/notes/${item.id}`;
    case "task":
      return "/tasks";
    case "event":
      return "/calendar";
  }
}

function LoadError({ tagId }: { tagId: string }) {
  return (
    <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
      <p className="font-semibold">This tag could not be loaded.</p>
      <p className="mt-1">Please check your connection and try again.</p>
      <a href={`/tags/${tagId}`} className="mt-3 inline-block font-semibold underline">
        Reload
      </a>
    </div>
  );
}

export default async function TagPage({ params }: { params: { tagId: string } }) {
  const { tagId } = params;
  if (!UUID_PATTERN.test(tagId)) notFound();

  const service = getTagService();
  const [tags, content] = await Promise.all([service.listTags(), service.contentForTag(tagId)]);

  if (!content.ok && content.error.code === "not_found") notFound();

  let body: React.ReactNode;
  let heading = "Tag";

  if (!tags.ok) {
    body = <LoadError tagId={tagId} />;
  } else {
    const tag = tags.value.find((t) => t.id === tagId);
    if (!tag) notFound();
    heading = tag.name;

    if (!content.ok) {
      body = <LoadError tagId={tagId} />;
    } else if (content.value.length === 0) {
      body = (
        <div className="rounded-xl bg-sky-softer p-4 text-center text-sm text-ink-muted">
          <p className="font-semibold text-ink">Nothing is tagged with “{tag.name}” yet.</p>
        </div>
      );
    } else {
      const items = content.value;
      body = (
        <div className="space-y-6">
          {GROUPS.map(({ type, heading: groupHeading }) => {
            const group = items.filter((item) => item.type === type);
            if (group.length === 0) return null;
            return (
              <section key={type} aria-labelledby={`group-${type}`}>
                <h2 id={`group-${type}`} className="mb-2 text-lg font-semibold text-ink">
                  {groupHeading} ({group.length})
                </h2>
                <ul className="space-y-1">
                  {group.map((item) => (
                    <li key={`${item.type}-${item.id}`}>
                      <Link
                        href={itemHref(item)}
                        className="block rounded-xl bg-sky-softer px-3 py-2 text-sm text-ink hover:bg-sky-soft"
                      >
                        {item.title}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      );
    }
  }

  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="mb-6 flex items-center justify-between gap-3">
        <h1 className="min-w-0 break-words text-2xl font-bold text-ink">{heading}</h1>
        <Link href="/tags" className="btn-ghost shrink-0 px-3 py-1 text-sm">
          ← All tags
        </Link>
      </header>
      {body}
    </main>
  );
}
