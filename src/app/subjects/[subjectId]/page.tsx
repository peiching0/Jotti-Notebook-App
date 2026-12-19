import Link from "next/link";
import { notFound } from "next/navigation";
import { getSubjectService } from "@/lib/services/subjects";

export const metadata = { title: "Subject · Jotti" };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function LoadError({ subjectId }: { subjectId: string }) {
  return (
    <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
      <p className="font-semibold">This subject could not be loaded.</p>
      <p className="mt-1">Please check your connection and try again.</p>
      <a href={`/subjects/${subjectId}`} className="mt-3 inline-block font-semibold underline">
        Reload
      </a>
    </div>
  );
}

export default async function SubjectPage({ params }: { params: { subjectId: string } }) {
  const { subjectId } = params;
  if (!UUID_PATTERN.test(subjectId)) notFound();

  const service = getSubjectService();
  const [subjects, pages] = await Promise.all([
    service.list(),
    service.pagesOfSubject(subjectId),
  ]);

  if (!pages.ok && pages.error.code === "not_authorized") notFound();

  let body: React.ReactNode;
  let heading = "Subject";

  if (!subjects.ok || !pages.ok) {
    body = <LoadError subjectId={subjectId} />;
  } else {
    const subject = subjects.value.find((s) => s.id === subjectId);
    if (!subject) notFound();
    heading = subject.name;

    const count = pages.value.length;
    body = (
      <div className="space-y-4">
        <div
          className="card space-y-2 border-l-8"
          style={{ borderLeftColor: subject.color }}
        >
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="inline-block h-4 w-4 shrink-0 rounded-full border border-black/10"
              style={{ backgroundColor: subject.color }}
            />
            <p className="text-sm font-semibold text-ink">
              {count} {count === 1 ? "page" : "pages"}
            </p>
          </div>
          {subject.description ? (
            <p className="whitespace-pre-wrap break-words text-sm text-ink-muted">
              {subject.description}
            </p>
          ) : null}
        </div>

        {count === 0 ? (
          <div className="rounded-xl bg-sky-softer p-4 text-center text-sm text-ink-muted">
            <p className="font-semibold text-ink">No pages in “{subject.name}” yet.</p>
            <p className="mt-1">Choose this subject on a page to file it here.</p>
          </div>
        ) : (
          <ul aria-label="Pages in this subject" className="space-y-1">
            {pages.value.map((page) => (
              <li key={page.id}>
                <Link
                  href={`/notes/${page.id}`}
                  className="block rounded-xl bg-sky-softer px-3 py-2 text-sm text-ink hover:bg-sky-soft"
                >
                  {page.title || "Untitled"}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="mb-6 flex items-center justify-between gap-3">
        <h1 className="min-w-0 break-words text-2xl font-bold text-ink">{heading}</h1>
        <Link href="/subjects" className="btn-ghost shrink-0 px-3 py-1 text-sm">
          ← All subjects
        </Link>
      </header>
      {body}
    </main>
  );
}
