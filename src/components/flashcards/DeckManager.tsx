"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import {
  createDeckAction,
  deleteDeckAction,
  renameDeckAction,
} from "@/app/flashcards/actions";
import {
  DECK_NAME_MAX,
  type Deck,
  type DeckWithCount,
  type FlashcardActionResult,
} from "@/lib/services/flashcards/types";

const GENERIC_ERROR = "Something went wrong. Please try again.";

interface FormError {
  message: string;
  field?: string;
}

function sortDecks(decks: readonly DeckWithCount[]): DeckWithCount[] {
  return [...decks].sort(
    (a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

function cardsLabel(count: number): string {
  return `${count} ${count === 1 ? "card" : "cards"}`;
}

/** A single-field deck name form, used for creating and renaming. */
function DeckNameForm({
  initialName,
  heading,
  submitLabel,
  pendingLabel,
  pending,
  clearOnSuccess,
  autoFocus,
  onSubmit,
  onCancel,
}: {
  initialName: string;
  heading: string;
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  clearOnSuccess?: boolean;
  autoFocus?: boolean;
  onSubmit: (name: string) => Promise<FlashcardActionResult<Deck>>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<FormError | null>(null);
  const baseId = useId();
  const errorId = `${baseId}-error`;
  const hintId = `${baseId}-hint`;

  async function submit() {
    setError(null);
    const result = await onSubmit(name);
    if (!result.ok) {
      setError({ message: result.message, field: result.field });
      return;
    }
    if (clearOnSuccess) setName(initialName);
  }

  return (
    <form
      noValidate
      aria-label={heading}
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="space-y-1">
        <label htmlFor={`${baseId}-name`} className="block text-sm font-semibold text-ink">
          Deck name
        </label>
        <input
          id={`${baseId}-name`}
          value={name}
          onChange={(event) => setName(event.target.value)}
          disabled={pending}
          autoFocus={autoFocus}
          autoComplete="off"
          placeholder="e.g. Biology vocabulary"
          className="input-field"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${hintId} ${errorId}` : hintId}
        />
        <p id={hintId} className="text-xs text-ink-muted">
          1 to {DECK_NAME_MAX} characters
        </p>
        {error ? (
          <p id={errorId} role="alert" className="text-sm text-rose-600">
            {error.message}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={pending} className="btn-primary px-4 py-2 text-sm">
          {pending ? pendingLabel : submitLabel}
        </button>
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            disabled={pending}
            className="btn-ghost px-4 py-2 text-sm"
          >
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}

export function DeckManager({ initialDecks }: { initialDecks: DeckWithCount[] }) {
  const router = useRouter();
  const [decks, setDecks] = useState<DeckWithCount[]>(() => sortDecks(initialDecks));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // Re-sync when the server sends fresh data (e.g. after router.refresh()).
  useEffect(() => {
    setDecks(sortDecks(initialDecks));
  }, [initialDecks]);

  async function run<T>(
    action: () => Promise<FlashcardActionResult<T>>
  ): Promise<FlashcardActionResult<T>> {
    setPending(true);
    setBanner(null);
    try {
      return await action();
    } catch {
      return { ok: false, message: GENERIC_ERROR };
    } finally {
      setPending(false);
    }
  }

  async function create(name: string): Promise<FlashcardActionResult<Deck>> {
    const result = await run(() => createDeckAction(name));
    if (result.ok) {
      const created: DeckWithCount = { ...result.value, cardCount: 0 };
      setDecks((prev) =>
        sortDecks(prev.some((d) => d.id === created.id) ? prev : [...prev, created])
      );
      router.refresh();
    }
    return result;
  }

  async function rename(deck: DeckWithCount, name: string): Promise<FlashcardActionResult<Deck>> {
    const result = await run(() => renameDeckAction(deck.id, name));
    if (result.ok) {
      const updated = result.value;
      setDecks((prev) =>
        sortDecks(prev.map((d) => (d.id === updated.id ? { ...d, name: updated.name } : d)))
      );
      setEditingId(null);
      router.refresh();
    }
    return result;
  }

  async function remove(deck: DeckWithCount) {
    const result = await run(() => deleteDeckAction(deck.id));
    if (!result.ok) {
      setBanner(result.message);
      return;
    }
    setDecks((prev) => prev.filter((d) => d.id !== deck.id));
    setConfirmingId(null);
    router.refresh();
  }

  const createForm = (
    <section className="card" aria-label="Create deck">
      <h2 className="mb-3 text-lg font-semibold text-ink">Create deck</h2>
      <DeckNameForm
        initialName=""
        heading="Create deck"
        submitLabel="Create deck"
        pendingLabel="Creating…"
        pending={pending}
        clearOnSuccess
        onSubmit={create}
      />
    </section>
  );

  return (
    <div className="space-y-6">
      {decks.length === 0 ? (
        <>
          <div className="rounded-xl bg-sky-softer p-4 text-center text-sm text-ink-muted">
            <p className="font-semibold text-ink">No decks yet</p>
            <p className="mt-1">Create your first deck to start making flashcards.</p>
          </div>
          {createForm}
        </>
      ) : (
        createForm
      )}

      {banner ? (
        <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
          {banner}
        </p>
      ) : null}

      {decks.length > 0 ? (
        <ul aria-label="Your decks" className="space-y-3">
          {decks.map((deck) => (
            <li key={deck.id} className="card">
              {editingId === deck.id ? (
                <DeckNameForm
                  initialName={deck.name}
                  heading={`Rename ${deck.name}`}
                  submitLabel="Save"
                  pendingLabel="Saving…"
                  pending={pending}
                  autoFocus
                  onSubmit={(name) => rename(deck, name)}
                  onCancel={() => setEditingId(null)}
                />
              ) : (
                <div className="space-y-2">
                  <div className="min-w-0">
                    <h3 className="break-words text-lg font-semibold text-ink">
                      <Link href={`/flashcards/${deck.id}`} className="hover:underline">
                        {deck.name}
                      </Link>
                    </h3>
                    <p className="text-sm text-ink-muted">{cardsLabel(deck.cardCount)}</p>
                  </div>

                  {confirmingId === deck.id ? (
                    <div role="group" aria-label={`Delete ${deck.name}`} className="space-y-2">
                      <p className="text-sm text-ink">
                        Delete “{deck.name}”? Its {cardsLabel(deck.cardCount)} will be deleted too.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void remove(deck)}
                          disabled={pending}
                          className="rounded-pill bg-rose-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                          {pending ? "Deleting…" : "Delete deck"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmingId(null)}
                          disabled={pending}
                          className="btn-ghost px-4 py-1.5 text-sm"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {deck.cardCount > 0 ? (
                        <Link
                          href={`/flashcards/${deck.id}/study?mode=all`}
                          aria-label={`Study ${deck.name}`}
                          className="btn-primary px-3 py-1 text-sm"
                        >
                          Study
                        </Link>
                      ) : null}
                      <Link
                        href={`/flashcards/${deck.id}`}
                        aria-label={`Open ${deck.name}`}
                        className="btn-ghost px-3 py-1 text-sm"
                      >
                        Open
                      </Link>
                      <button
                        type="button"
                        onClick={() => {
                          setBanner(null);
                          setConfirmingId(null);
                          setEditingId(deck.id);
                        }}
                        disabled={pending}
                        aria-label={`Rename ${deck.name}`}
                        className="btn-ghost px-3 py-1 text-sm"
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBanner(null);
                          setEditingId(null);
                          setConfirmingId(deck.id);
                        }}
                        disabled={pending}
                        aria-label={`Delete ${deck.name}`}
                        className="btn-ghost px-3 py-1 text-sm text-rose-700"
                      >
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
