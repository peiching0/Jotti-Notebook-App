import Link from "next/link";
import { notFound } from "next/navigation";
import { StudySession } from "@/components/flashcards/StudySession";
import { getFlashcardService } from "@/lib/services/flashcards";
import { isStudyMode, type StudyMode } from "@/lib/services/flashcards/types";

export const metadata = { title: "Study · Jotti" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function StudyPage({
  params,
  searchParams,
}: {
  params: { deckId: string };
  searchParams?: { mode?: string | string[] };
}) {
  const { deckId } = params;
  if (!UUID_RE.test(deckId)) notFound();

  const rawMode = Array.isArray(searchParams?.mode) ? searchParams?.mode[0] : searchParams?.mode;
  const mode: StudyMode = isStudyMode(rawMode) ? rawMode : "all";

  const result = await getFlashcardService().startStudy(deckId, mode);

  if (!result.ok) {
    if (result.error.code === "not_authorized") notFound();

    if (result.error.code === "validation" && result.error.field === "deck") {
      return (
        <main className="mx-auto max-w-2xl p-6">
          <div role="status" className="card text-center">
            <h1 className="text-xl font-semibold text-ink">Nothing to study yet</h1>
            <p className="mt-2 text-sm text-ink-muted">{result.error.message}</p>
            <Link href={`/flashcards/${deckId}`} className="btn-primary mt-4 inline-block px-4 py-2 text-sm">
              Add cards to this deck
            </Link>
          </div>
        </main>
      );
    }

    return (
      <main className="mx-auto max-w-2xl p-6">
        <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
          <p className="font-semibold">The study session could not be started.</p>
          <p className="mt-1">Please check your connection and try again.</p>
          <a
            href={`/flashcards/${deckId}/study?mode=${mode}`}
            className="mt-3 inline-block font-semibold underline"
          >
            Reload
          </a>
        </div>
      </main>
    );
  }

  const start = result.value;

  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="mb-6 flex items-center justify-between gap-3">
        <h1 className="min-w-0 break-words text-2xl font-bold text-ink">{start.deckName}</h1>
        <Link href={`/flashcards/${deckId}`} className="btn-ghost shrink-0 px-3 py-1 text-sm">
          ← Back to deck
        </Link>
      </header>
      {/* Keyed so a different mode or deck always starts a fresh session. */}
      <StudySession key={`${start.deckId}-${start.mode}`} start={start} />
    </main>
  );
}
