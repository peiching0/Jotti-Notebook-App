"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { recordMarkAction } from "@/app/flashcards/actions";
import type { Mark, StudyStart } from "@/lib/services/flashcards/types";
import {
  counts,
  currentCard,
  isComplete,
  markCurrent,
  reveal,
  startSession,
  visibleSide,
  type SessionState,
} from "@/lib/study/session";

const GENERIC_ERROR = "Something went wrong. Please try again.";

/** True when a key press should be left to the focused element (buttons, fields, links). */
function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    ["BUTTON", "A", "INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
  );
}

export function StudySession({ start }: { start: StudyStart }) {
  const [session, setSession] = useState<SessionState>(() => startSession(start.cards));
  const [saveError, setSaveError] = useState<string | null>(null);

  const complete = isComplete(session);
  const card = currentCard(session);
  const side = visibleSide(session);
  const { total, reviewed, remaining } = counts(session);

  const handleReveal = useCallback(() => {
    setSession((prev) => (isComplete(prev) ? prev : reveal(prev)));
  }, []);

  const handleMark = useCallback(
    (mark: Mark) => {
      const target = currentCard(session);
      if (!target || !session.revealed) return;
      // Advance immediately; saving happens in the background and never blocks.
      setSession(markCurrent(session, mark));
      void (async () => {
        try {
          const result = await recordMarkAction(target.id, mark);
          if (!result.ok) setSaveError(result.message);
        } catch {
          setSaveError(GENERIC_ERROR);
        }
      })();
    },
    [session]
  );

  function restart() {
    setSaveError(null);
    setSession(startSession(start.cards));
  }

  // Keyboard shortcuts. Space/Enter on a focused button keeps its native behaviour.
  useEffect(() => {
    if (complete) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isInteractiveTarget(event.target)) return;
      if (!session.revealed) {
        if (event.key === " " || event.key === "Enter") {
          event.preventDefault();
          handleReveal();
        }
        return;
      }
      if (event.key === "1") handleMark("known");
      else if (event.key === "2") handleMark("needs_review");
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [complete, session.revealed, handleReveal, handleMark]);

  const saveErrorLine = saveError ? (
    <p role="alert" className="mt-4 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
      A mark could not be saved: {saveError}
    </p>
  ) : null;

  if (complete) {
    const known = session.marks.filter((m) => m.mark === "known").length;
    const needsReview = session.marks.filter((m) => m.mark === "needs_review").length;

    if (start.cards.length === 0) {
      return (
        <section aria-label="Study session" className="card text-center">
          <p role="status" className="text-lg font-semibold text-ink">
            Nothing to review — every card is marked as known.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Link href={`/flashcards/${start.deckId}`} className="btn-ghost px-4 py-2 text-sm">
              Back to deck
            </Link>
            <a
              href={`/flashcards/${start.deckId}/study?mode=all`}
              className="btn-primary px-4 py-2 text-sm"
            >
              Study all cards
            </a>
          </div>
        </section>
      );
    }

    return (
      <section aria-label="Study session" className="card text-center">
        <h2 role="status" className="text-xl font-semibold text-ink">
          Session complete
        </h2>
        <p className="mt-2 text-sm text-ink-muted">
          You reviewed {reviewed} {reviewed === 1 ? "card" : "cards"}.
        </p>
        <dl className="mt-4 flex justify-center gap-8">
          <div>
            <dt className="text-xs font-bold uppercase tracking-wide text-ink-muted">Known</dt>
            <dd className="text-2xl font-bold text-ink">{known}</dd>
          </div>
          <div>
            <dt className="text-xs font-bold uppercase tracking-wide text-ink-muted">
              Needs review
            </dt>
            <dd className="text-2xl font-bold text-ink">{needsReview}</dd>
          </div>
        </dl>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button type="button" onClick={restart} className="btn-primary px-4 py-2 text-sm">
            Study again
          </button>
          {needsReview > 0 ? (
            // A full page load, so the next session reflects the marks just recorded.
            <a
              href={`/flashcards/${start.deckId}/study?mode=needs_review`}
              className="btn-ghost px-4 py-2 text-sm"
            >
              Study cards to review
            </a>
          ) : null}
          <Link href={`/flashcards/${start.deckId}`} className="btn-ghost px-4 py-2 text-sm">
            Back to deck
          </Link>
        </div>
        {saveErrorLine}
      </section>
    );
  }

  const position = Math.min(reviewed + 1, total);
  const announcement =
    card === null
      ? ""
      : session.revealed
        ? `Answer: ${card.back}`
        : `Card ${position} of ${total}. Question: ${card.front}`;

  return (
    <section aria-label="Study session" className="space-y-4">
      <div>
        <p className="text-sm text-ink-muted">
          Reviewed {reviewed} of {total} • {remaining} remaining
        </p>
        <div
          role="progressbar"
          aria-label="Study progress"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={reviewed}
          className="mt-1 h-2 overflow-hidden rounded-full bg-sky-soft"
        >
          <div
            className="h-full bg-sky-deep transition-all"
            style={{ width: total > 0 ? `${(reviewed / total) * 100}%` : "0%" }}
          />
        </div>
      </div>

      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>

      {card ? (
        <div className="card flex min-h-[12rem] flex-col justify-center text-center">
          <p className="text-xs font-bold uppercase tracking-wide text-ink-muted">
            {side === "back" ? "Answer" : "Question"}
          </p>
          <p className="mt-2 whitespace-pre-wrap break-words text-2xl font-semibold text-ink">
            {side === "back" ? card.back : card.front}
          </p>
        </div>
      ) : null}

      {session.revealed ? (
        <div role="group" aria-label="Mark this card" className="flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => handleMark("known")}
            aria-keyshortcuts="1"
            className="btn-primary px-5 py-2 text-sm"
          >
            I know this
          </button>
          <button
            type="button"
            onClick={() => handleMark("needs_review")}
            aria-keyshortcuts="2"
            className="btn-ghost px-5 py-2 text-sm"
          >
            Needs review
          </button>
        </div>
      ) : (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={handleReveal}
            aria-keyshortcuts="Space"
            className="btn-primary px-5 py-2 text-sm"
          >
            Show answer
          </button>
        </div>
      )}

      {saveErrorLine}
    </section>
  );
}
