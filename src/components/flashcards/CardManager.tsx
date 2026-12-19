"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import {
  createCardAction,
  deleteCardAction,
  editCardAction,
} from "@/app/flashcards/actions";
import {
  CARD_TEXT_MAX,
  type Flashcard,
  type FlashcardActionResult,
} from "@/lib/services/flashcards/types";

const GENERIC_ERROR = "Something went wrong. Please try again.";

interface CardValues {
  front: string;
  back: string;
}

interface FormError {
  message: string;
  field?: string;
}

const EMPTY: CardValues = { front: "", back: "" };

function sortCards(cards: readonly Flashcard[]): Flashcard[] {
  return [...cards].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** Front and back fields, used for adding and editing a card. */
function CardForm({
  initial,
  heading,
  submitLabel,
  pendingLabel,
  pending,
  clearOnSuccess,
  autoFocus,
  onSubmit,
  onCancel,
}: {
  initial: CardValues;
  heading: string;
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  clearOnSuccess?: boolean;
  autoFocus?: boolean;
  onSubmit: (values: CardValues) => Promise<FlashcardActionResult<Flashcard>>;
  onCancel?: () => void;
}) {
  const [values, setValues] = useState<CardValues>(initial);
  const [error, setError] = useState<FormError | null>(null);
  const baseId = useId();
  const errorId = (field: string) => `${baseId}-${field}-error`;
  const hintId = (field: string) => `${baseId}-${field}-hint`;

  const fieldError = (field: "front" | "back") =>
    error && error.field === field ? error.message : null;
  const bannerError =
    error && error.field !== "front" && error.field !== "back" ? error.message : null;

  async function submit() {
    setError(null);
    const result = await onSubmit(values);
    if (!result.ok) {
      setError({ message: result.message, field: result.field });
      return;
    }
    if (clearOnSuccess) setValues(EMPTY);
  }

  function renderField(field: "front" | "back", label: string, focus: boolean) {
    const message = fieldError(field);
    return (
      <div className="space-y-1">
        <label htmlFor={`${baseId}-${field}`} className="block text-sm font-semibold text-ink">
          {label}
        </label>
        <textarea
          id={`${baseId}-${field}`}
          value={values[field]}
          onChange={(event) => setValues({ ...values, [field]: event.target.value })}
          disabled={pending}
          autoFocus={focus}
          rows={3}
          className="input-field"
          aria-invalid={message ? true : undefined}
          aria-describedby={message ? `${hintId(field)} ${errorId(field)}` : hintId(field)}
        />
        <p id={hintId(field)} className="text-xs text-ink-muted">
          1 to {CARD_TEXT_MAX} characters
        </p>
        {message ? (
          <p id={errorId(field)} role="alert" className="text-sm text-rose-600">
            {message}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <form
      noValidate
      aria-label={heading}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {renderField("front", "Front", Boolean(autoFocus))}
      {renderField("back", "Back", false)}

      {bannerError ? (
        <p role="alert" className="text-sm text-rose-600">
          {bannerError}
        </p>
      ) : null}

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

export function CardManager({
  deckId,
  initialCards,
}: {
  deckId: string;
  initialCards: Flashcard[];
}) {
  const router = useRouter();
  const [cards, setCards] = useState<Flashcard[]>(() => sortCards(initialCards));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // Re-sync when the server sends fresh data (e.g. after router.refresh()).
  useEffect(() => {
    setCards(sortCards(initialCards));
  }, [initialCards]);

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

  async function create(values: CardValues): Promise<FlashcardActionResult<Flashcard>> {
    const result = await run(() => createCardAction(deckId, values.front, values.back));
    if (result.ok) {
      const created = result.value;
      setCards((prev) => sortCards(prev.some((c) => c.id === created.id) ? prev : [...prev, created]));
      router.refresh();
    }
    return result;
  }

  async function edit(card: Flashcard, values: CardValues): Promise<FlashcardActionResult<Flashcard>> {
    const result = await run(() =>
      editCardAction(card.id, { front: values.front, back: values.back })
    );
    if (result.ok) {
      const updated = result.value;
      setCards((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setEditingId(null);
      router.refresh();
    }
    return result;
  }

  async function remove(card: Flashcard) {
    const result = await run(() => deleteCardAction(card.id));
    if (!result.ok) {
      setBanner(result.message);
      return;
    }
    setCards((prev) => prev.filter((c) => c.id !== card.id));
    setConfirmingId(null);
    router.refresh();
  }

  const addForm = (
    <section className="card" aria-label="Add flashcard">
      <h2 className="mb-3 text-lg font-semibold text-ink">Add flashcard</h2>
      <CardForm
        initial={EMPTY}
        heading="Add flashcard"
        submitLabel="Add card"
        pendingLabel="Adding…"
        pending={pending}
        clearOnSuccess
        onSubmit={create}
      />
    </section>
  );

  return (
    <div className="space-y-6">
      {cards.length === 0 ? (
        <>
          <div className="rounded-xl bg-sky-softer p-4 text-center text-sm text-ink-muted">
            <p className="font-semibold text-ink">No flashcards yet</p>
            <p className="mt-1">Add your first card below.</p>
          </div>
          {addForm}
        </>
      ) : (
        addForm
      )}

      {banner ? (
        <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
          {banner}
        </p>
      ) : null}

      {cards.length > 0 ? (
        <ul aria-label="Flashcards" className="space-y-3">
          {cards.map((card, index) => (
            <li key={card.id} className="card">
              {editingId === card.id ? (
                <CardForm
                  initial={{ front: card.front, back: card.back }}
                  heading={`Edit card ${index + 1}`}
                  submitLabel="Save"
                  pendingLabel="Saving…"
                  pending={pending}
                  autoFocus
                  onSubmit={(values) => edit(card, values)}
                  onCancel={() => setEditingId(null)}
                />
              ) : (
                <div className="space-y-3">
                  <dl className="space-y-2">
                    <div>
                      <dt className="text-xs font-bold uppercase tracking-wide text-ink-muted">
                        Front
                      </dt>
                      <dd className="whitespace-pre-wrap break-words text-ink">{card.front}</dd>
                    </div>
                    <div>
                      <dt className="text-xs font-bold uppercase tracking-wide text-ink-muted">
                        Back
                      </dt>
                      <dd className="whitespace-pre-wrap break-words text-ink">{card.back}</dd>
                    </div>
                  </dl>

                  {confirmingId === card.id ? (
                    <div role="group" aria-label={`Delete card ${index + 1}`} className="space-y-2">
                      <p className="text-sm text-ink">Delete this card? This cannot be undone.</p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void remove(card)}
                          disabled={pending}
                          className="rounded-pill bg-rose-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                          {pending ? "Deleting…" : "Delete card"}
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
                      <button
                        type="button"
                        onClick={() => {
                          setBanner(null);
                          setConfirmingId(null);
                          setEditingId(card.id);
                        }}
                        disabled={pending}
                        aria-label={`Edit card ${index + 1}`}
                        className="btn-ghost px-3 py-1 text-sm"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBanner(null);
                          setEditingId(null);
                          setConfirmingId(card.id);
                        }}
                        disabled={pending}
                        aria-label={`Delete card ${index + 1}`}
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
