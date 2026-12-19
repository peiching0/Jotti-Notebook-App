import Link from "next/link";
import { notFound } from "next/navigation";
import { CardManager } from "@/components/flashcards/CardManager";
import { getFlashcardService } from "@/lib/services/flashcards";

export const metadata = { title: "Deck · Jotti" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ErrorPanel({ href }: { href: string }) {
  return (
    <div role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">
      <p className="font-semibold">This deck could not be loaded.</p>
      <p className="mt-1">Please check your connection and try again.</p>
      <a href={href} className="mt-3 inline-block font-semibold underline">
        Reload
      </a>
    </div>
  );
}

export default async function DeckPage({ params }: { params: { deckId: string } }) {
  const { deckId } = params;
  if (!UUID_RE.test(deckId)) notFound();

  const service = getFlashcardService();
  const [decks, cards] = await Promise.all([service.listDecks(), service.listCards(deckId)]);

  if (!decks.ok) {
    return (
      <main className="mx-auto max-w-2xl p-6">
        <ErrorPanel href={`/flashcards/${deckId}`} />
      </main>
    );
  }
  const deck = decks.value.find((d) => d.id === deckId);
  if (!deck) notFound();

  if (!cards.ok) {
    if (cards.error.code === "not_authorized") notFound();
    return (
      <main className="mx-auto max-w-2xl p-6">
        <ErrorPanel href={`/flashcards/${deckId}`} />
      </main>
    );
  }

  const count = cards.value.length;
  const hasCards = count > 0;

  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="mb-6 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-bold text-ink">{deck.name}</h1>
            <p className="text-sm text-ink-muted">
              {count} {count === 1 ? "card" : "cards"}
            </p>
          </div>
          <Link href="/flashcards" className="btn-ghost shrink-0 px-3 py-1 text-sm">
            ← All decks
          </Link>
        </div>

        {hasCards ? (
          <div className="flex flex-wrap gap-2">
            <Link href={`/flashcards/${deckId}/study?mode=all`} className="btn-primary px-4 py-2 text-sm">
              Study all cards
            </Link>
            <Link
              href={`/flashcards/${deckId}/study?mode=needs_review`}
              className="btn-ghost px-4 py-2 text-sm"
            >
              Study cards to review
            </Link>
          </div>
        ) : (
          <p className="text-sm text-ink-muted">Add a flashcard below to start studying.</p>
        )}
      </header>

      <CardManager deckId={deckId} initialCards={cards.value} />
    </main>
  );
}
