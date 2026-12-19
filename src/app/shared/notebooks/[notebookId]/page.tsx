import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessBadge } from "@/components/sharing/AccessBadge";
import { getSharingService } from "@/lib/services/sharing";

export const metadata = { title: "Shared notebook · Jotti" };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function SharedNotebookPage({
  params,
}: {
  params: { notebookId: string };
}) {
  const { notebookId } = params;
  if (!UUID_PATTERN.test(notebookId)) notFound();

  const result = await getSharingService().sharedNotebook(notebookId);

  if (!result.ok) {
    if (result.error.code === "not_authorized") notFound();
    return (
      <main className="mx-auto max-w-2xl p-6">
        <header className="mb-6 flex items-center justify-between gap-3">
          <h1 className="text-2xl font-bold text-ink">Shared notebook</h1>
          <Link href="/shared" className="btn-ghost shrink-0 px-3 py-1 text-sm">
            ← Shared with me
          </Link>
        </header>
        <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
          <p className="font-semibold">This notebook could not be loaded.</p>
          <p className="mt-1">Please check your connection and try again.</p>
          <a href={`/shared/notebooks/${notebookId}`} className="mt-3 inline-block font-semibold underline">
            Reload
          </a>
        </div>
      </main>
    );
  }

  const notebook = result.value;

  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="mb-4 flex items-center justify-between gap-3">
        <h1 className="min-w-0 break-words text-2xl font-bold text-ink">{notebook.name}</h1>
        <Link href="/shared" className="btn-ghost shrink-0 px-3 py-1 text-sm">
          ← Shared with me
        </Link>
      </header>

      <div className="mb-6 flex flex-wrap items-center gap-2">
        <AccessBadge level={notebook.level} />
        {notebook.level === "view" ? (
          <p className="text-sm text-ink-muted">You can read but not change this notebook.</p>
        ) : null}
      </div>

      {notebook.sections.length === 0 ? (
        <div className="rounded-xl bg-sky-softer p-4 text-center text-sm text-ink-muted">
          <p className="font-semibold text-ink">This notebook has no sections yet</p>
        </div>
      ) : (
        <div className="space-y-6">
          {notebook.sections.map((section) => (
            <section key={section.id} aria-labelledby={`section-${section.id}`}>
              <h2 id={`section-${section.id}`} className="mb-2 text-lg font-semibold text-ink">
                {section.name}
              </h2>
              {section.pages.length === 0 ? (
                <p className="text-sm text-ink-muted">No pages in this section.</p>
              ) : (
                <ul className="space-y-1">
                  {section.pages.map((page) => (
                    <li key={page.id}>
                      <Link
                        href={`/notes/${page.id}`}
                        className="block rounded-xl bg-sky-softer px-3 py-2 text-sm text-ink hover:bg-sky-soft"
                      >
                        {page.title}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      )}
    </main>
  );
}
