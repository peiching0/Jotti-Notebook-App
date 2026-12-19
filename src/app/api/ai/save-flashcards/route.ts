import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import type { GeneratedCard, SaveFlashcardsRequest } from "@/lib/ai/types";
import type { AppError } from "@/lib/core/result";
import { getApplyService } from "@/lib/services/ai";
import { isRecord, jsonError, readJsonBody } from "@/lib/services/ai/http";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 1_000_000;
const MAX_CARDS = 200;

function invalid(message: string, field: string): AppError {
  return { code: "validation", message, field };
}

/** Checks the body types at runtime. */
function parseRequest(
  body: unknown
): { ok: true; request: SaveFlashcardsRequest } | { ok: false; error: AppError } {
  if (!isRecord(body) || typeof body.deckName !== "string") {
    return { ok: false, error: invalid("Enter a deck name.", "deckName") };
  }
  const { deckName, cards } = body;
  if (!Array.isArray(cards) || cards.length > MAX_CARDS) {
    return {
      ok: false,
      error: invalid(`Provide at most ${MAX_CARDS} flashcards.`, "cards"),
    };
  }
  const list: GeneratedCard[] = [];
  for (const card of cards as unknown[]) {
    if (!isRecord(card) || typeof card.front !== "string" || typeof card.back !== "string") {
      return {
        ok: false,
        error: invalid("Each flashcard needs a front and a back.", "cards"),
      };
    }
    list.push({ front: card.front, back: card.back });
  }
  return { ok: true, request: { deckName, cards: list } };
}

/**
 * R18.5: save generated flashcards as one new deck. Success: `{ outcome }`
 * with the cards that were rejected; no deck is created when none is valid.
 */
export async function POST(request: Request) {
  const parsed = await readJsonBody(request, MAX_BODY_BYTES);
  if (!parsed.ok) return parsed.response;

  const checked = parseRequest(parsed.body);
  if (!checked.ok) return jsonError(checked.error);

  const result = await getApplyService().saveFlashcardDeck(checked.request);
  if (!result.ok) return jsonError(result.error);

  revalidatePath("/flashcards");
  return NextResponse.json({ outcome: result.value });
}
