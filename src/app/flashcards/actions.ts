"use server";

import { revalidatePath } from "next/cache";
import type { Result } from "@/lib/core/result";
import { getFlashcardService } from "@/lib/services/flashcards";
import {
  isMark,
  type Deck,
  type FlashcardActionResult,
  type Flashcard,
} from "@/lib/services/flashcards/types";

const INVALID_REQUEST = {
  ok: false,
  message: "That request wasn't valid.",
} as const;

function failure(result: { ok: false; error: { message: string; field?: string } }) {
  return { ok: false, message: result.error.message, field: result.error.field } as const;
}

function refresh(deckId?: string): void {
  revalidatePath("/flashcards");
  if (deckId) revalidatePath(`/flashcards/${deckId}`);
  else revalidatePath("/flashcards/[deckId]", "page");
}

function finish<T>(result: Result<T>, deckId?: string): FlashcardActionResult<T> {
  if (!result.ok) return failure(result);
  refresh(deckId);
  return { ok: true, value: result.value };
}

function finishEmpty(result: Result<null>, deckId?: string): FlashcardActionResult {
  if (!result.ok) return failure(result);
  refresh(deckId);
  return { ok: true, value: undefined };
}

/** An optional text field: absent, or a string. Anything else is rejected. */
function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

/** Arguments come from the browser, so their types are re-checked here. */
export async function createDeckAction(name: string): Promise<FlashcardActionResult<Deck>> {
  if (typeof name !== "string") return INVALID_REQUEST;
  return finish(await getFlashcardService().createDeck(name));
}

export async function renameDeckAction(
  deckId: string,
  name: string
): Promise<FlashcardActionResult<Deck>> {
  if (typeof deckId !== "string" || typeof name !== "string") return INVALID_REQUEST;
  return finish(await getFlashcardService().renameDeck(deckId, name), deckId);
}

export async function deleteDeckAction(deckId: string): Promise<FlashcardActionResult> {
  if (typeof deckId !== "string") return INVALID_REQUEST;
  return finishEmpty(await getFlashcardService().deleteDeck(deckId), deckId);
}

export async function createCardAction(
  deckId: string,
  front: string,
  back: string
): Promise<FlashcardActionResult<Flashcard>> {
  if (typeof deckId !== "string" || typeof front !== "string" || typeof back !== "string") {
    return INVALID_REQUEST;
  }
  return finish(await getFlashcardService().createCard(deckId, front, back), deckId);
}

export async function editCardAction(
  cardId: string,
  patch: { front?: string; back?: string }
): Promise<FlashcardActionResult<Flashcard>> {
  if (
    typeof cardId !== "string" ||
    typeof patch !== "object" ||
    patch === null ||
    !isOptionalString(patch.front) ||
    !isOptionalString(patch.back)
  ) {
    return INVALID_REQUEST;
  }
  const { front, back } = patch;
  const result = await getFlashcardService().editCard(cardId, { front, back });
  return finish(result, result.ok ? result.value.deckId : undefined);
}

export async function deleteCardAction(cardId: string): Promise<FlashcardActionResult> {
  if (typeof cardId !== "string") return INVALID_REQUEST;
  return finishEmpty(await getFlashcardService().deleteCard(cardId));
}

/** The study screen keeps its own state, so nothing is revalidated here. */
export async function recordMarkAction(
  cardId: string,
  mark: string
): Promise<FlashcardActionResult> {
  if (typeof cardId !== "string" || !isMark(mark)) return INVALID_REQUEST;
  const result = await getFlashcardService().recordMark(cardId, mark);
  if (!result.ok) return failure(result);
  return { ok: true, value: undefined };
}
