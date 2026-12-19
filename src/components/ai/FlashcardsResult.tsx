"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { FlashcardsResult as FlashcardsResultData, SaveFlashcardsOutcome } from "@/lib/ai/types";
import { saveFlashcards } from "./aiClient";

interface FlashcardsResultProps {
  result: FlashcardsResultData;
  /** Title of the source page, if any; used for the default deck name. */
  pageTitle: string | null;
}

interface EditableCard {
  id: number;
  front: string;
  back: string;
}

const DECK_NAME_MAX = 100;

export function defaultDeckName(pageTitle: string | null): string {
  const title = pageTitle?.trim() ?? "";
  if (title.length === 0) return "AI flashcards";
  return `${title} flashcards`.slice(0, DECK_NAME_MAX);
}

export function FlashcardsResult({ result, pageTitle }: FlashcardsResultProps) {
  const abortRef = useRef<AbortController | null>(null);
  const [deckName, setDeckName] = useState(() => defaultDeckName(pageTitle));
  const [cards, setCards] = useState<EditableCard[]>(() =>
    result.cards.map((card, index) => ({ id: index, front: card.front, back: card.back })),
  );
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<SaveFlashcardsOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  function updateCard(id: number, patch: Partial<Pick<EditableCard, "front" | "back">>) {
    setCards((current) => current.map((card) => (card.id === id ? { ...card, ...patch } : card)));
  }

  function removeCard(id: number) {
    setCards((current) => current.filter((card) => card.id !== id));
  }

  async function save() {
    if (saving || cards.length === 0) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setSaving(true);
    setError(null);
    setOutcome(null);
    const response = await saveFlashcards(
      { deckName, cards: cards.map((card) => ({ front: card.front, back: card.back })) },
      controller.signal,
    );
    if (controller.signal.aborted) return;
    setSaving(false);
    if (!response.ok) {
      setError(response.message);
      return;
    }
    setOutcome(response.value);
  }

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor="ai-deck-name" className="mb-1 block text-sm font-semibold text-ink">
          Deck name
        </label>
        <input
          id="ai-deck-name"
          type="text"
          className="input-field"
          value={deckName}
          disabled={saving}
          onChange={(event) => setDeckName(event.target.value)}
        />
      </div>

      {cards.length === 0 ? (
        <p className="text-sm text-ink-muted">All cards were removed. Run the tool again to get new ones.</p>
      ) : (
        <ol className="space-y-3">
          {cards.map((card, index) => (
            <li key={card.id} className="rounded-xl bg-sky-softer p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-ink">Card {index + 1}</span>
                <button
                  type="button"
                  className="btn-ghost px-3 py-1 text-xs"
                  disabled={saving}
                  aria-label={`Remove card ${index + 1}`}
                  onClick={() => removeCard(card.id)}
                >
                  Remove
                </button>
              </div>
              <label htmlFor={`ai-card-front-${card.id}`} className="block text-xs font-semibold text-ink-muted">
                Front
              </label>
              <textarea
                id={`ai-card-front-${card.id}`}
                className="input-field mb-2 min-h-[3.5rem] resize-y"
                value={card.front}
                disabled={saving}
                onChange={(event) => updateCard(card.id, { front: event.target.value })}
              />
              <label htmlFor={`ai-card-back-${card.id}`} className="block text-xs font-semibold text-ink-muted">
                Back
              </label>
              <textarea
                id={`ai-card-back-${card.id}`}
                className="input-field min-h-[3.5rem] resize-y"
                value={card.back}
                disabled={saving}
                onChange={(event) => updateCard(card.id, { back: event.target.value })}
              />
            </li>
          ))}
        </ol>
      )}

      <div>
        <button
          type="button"
          className="btn-primary"
          disabled={saving || cards.length === 0}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Save as deck"}
        </button>
      </div>

      {error ? (
        <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
          {error}
        </p>
      ) : null}

      {outcome ? (
        <div className="space-y-2 text-sm">
          <p role="status" className="text-ink">
            Saved {outcome.saved} {outcome.saved === 1 ? "card" : "cards"} to “{outcome.deckName}”.{" "}
            <Link href={`/flashcards/${outcome.deckId}`} className="font-semibold text-sky-deep underline">
              Open the deck
            </Link>
          </p>
          {outcome.rejected.length > 0 ? (
            <div role="alert" className="rounded-xl bg-rose-50 p-3 text-rose-700">
              <p className="font-semibold">Some cards were not saved:</p>
              <ul className="mt-1 list-disc pl-5">
                {outcome.rejected.map((item) => (
                  <li key={item.index}>
                    Card {item.index + 1}: {item.message}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
