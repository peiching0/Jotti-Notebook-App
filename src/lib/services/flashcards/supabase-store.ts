/**
 * Supabase implementation of the Flashcard_Service store.
 * Uses the cookie-bound client, so every statement runs under the signed-in
 * student's Row Level Security context.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { FlashcardStore, StoreError } from "./service";
import { isMark, type Deck, type Flashcard, type ReviewMark } from "./types";

const DECK_COLUMNS = "id, name, created_at";
const CARD_COLUMNS = "id, deck_id, front, back, created_at";

// PostgREST caps a response at 1000 rows by default.
const PAGE_SIZE = 1000;
// Keeps the `in (...)` list in the request URL short.
const ID_CHUNK = 500;

interface DeckRow {
  id: string;
  name: string;
  created_at: string;
}

interface CardRow {
  id: string;
  deck_id: string;
  front: string;
  back: string;
  created_at: string;
}

interface CardDeckRow {
  deck_id: string;
}

interface MarkRow {
  flashcard_id: string;
  mark: string;
  marked_at: string;
}

function toDeck(row: DeckRow): Deck {
  return { id: row.id, name: row.name, createdAt: row.created_at };
}

function toCard(row: CardRow): Flashcard {
  return {
    id: row.id,
    deckId: row.deck_id,
    front: row.front,
    back: row.back,
    createdAt: row.created_at,
  };
}

function toError(error: { code?: string; message: string } | null): StoreError | null {
  return error ? { code: error.code, message: error.message } : null;
}

export function createFlashcardStore(supabase: SupabaseClient): FlashcardStore {
  return {
    async listDecks() {
      const rows: DeckRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("decks")
          .select(DECK_COLUMNS)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) return { data: null, error: toError(error) };
        const batch = (data ?? []) as unknown as DeckRow[];
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      return { data: rows.map(toDeck), error: null };
    },

    async listCardDeckIds() {
      const rows: CardDeckRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("flashcards")
          .select("deck_id")
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) return { data: null, error: toError(error) };
        const batch = (data ?? []) as unknown as CardDeckRow[];
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      return { data: rows.map((row) => ({ deckId: row.deck_id })), error: null };
    },

    async getDeck(deckId) {
      const { data, error } = await supabase
        .from("decks")
        .select(DECK_COLUMNS)
        .eq("id", deckId)
        .limit(1);
      const row = ((data ?? []) as unknown as DeckRow[])[0];
      return { deck: row ? toDeck(row) : null, error: toError(error) };
    },

    async insertDeck(name) {
      const { data, error } = await supabase
        .from("decks")
        .insert({ name })
        .select(DECK_COLUMNS)
        .single();
      return {
        deck: data ? toDeck(data as unknown as DeckRow) : null,
        error: toError(error),
      };
    },

    async updateDeck(deckId, name) {
      const { data, error } = await supabase
        .from("decks")
        .update({ name })
        .eq("id", deckId)
        .select(DECK_COLUMNS);
      const row = ((data ?? []) as unknown as DeckRow[])[0];
      return { deck: row ? toDeck(row) : null, error: toError(error) };
    },

    async deleteDeck(deckId) {
      const { data, error } = await supabase
        .from("decks")
        .delete()
        .eq("id", deckId)
        .select("id");
      return { deleted: (data ?? []).length > 0, error: toError(error) };
    },

    async listCards(deckId) {
      const rows: CardRow[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("flashcards")
          .select(CARD_COLUMNS)
          .eq("deck_id", deckId)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) return { data: null, error: toError(error) };
        const batch = (data ?? []) as unknown as CardRow[];
        rows.push(...batch);
        if (batch.length < PAGE_SIZE) break;
      }
      return { data: rows.map(toCard), error: null };
    },

    async insertCard(deckId, front, back) {
      const { data, error } = await supabase
        .from("flashcards")
        .insert({ deck_id: deckId, front, back })
        .select(CARD_COLUMNS)
        .single();
      return {
        card: data ? toCard(data as unknown as CardRow) : null,
        error: toError(error),
      };
    },

    async updateCard(cardId, changes) {
      const { data, error } = await supabase
        .from("flashcards")
        .update(changes)
        .eq("id", cardId)
        .select(CARD_COLUMNS);
      const row = ((data ?? []) as unknown as CardRow[])[0];
      return { card: row ? toCard(row) : null, error: toError(error) };
    },

    async deleteCard(cardId) {
      const { data, error } = await supabase
        .from("flashcards")
        .delete()
        .eq("id", cardId)
        .select("id");
      return { deleted: (data ?? []).length > 0, error: toError(error) };
    },

    async listReviewMarks(cardIds) {
      const marks: ReviewMark[] = [];
      for (let start = 0; start < cardIds.length; start += ID_CHUNK) {
        const chunk = cardIds.slice(start, start + ID_CHUNK);
        for (let from = 0; ; from += PAGE_SIZE) {
          const { data, error } = await supabase
            .from("review_marks")
            .select("flashcard_id, mark, marked_at")
            .in("flashcard_id", chunk)
            .order("marked_at", { ascending: true })
            .order("id", { ascending: true })
            .range(from, from + PAGE_SIZE - 1);
          if (error) return { data: null, error: toError(error) };
          const batch = (data ?? []) as unknown as MarkRow[];
          for (const row of batch) {
            if (isMark(row.mark)) {
              marks.push({ cardId: row.flashcard_id, mark: row.mark, markedAt: row.marked_at });
            }
          }
          if (batch.length < PAGE_SIZE) break;
        }
      }
      return { data: marks, error: null };
    },

    async insertMark(cardId, mark) {
      const { error } = await supabase
        .from("review_marks")
        .insert({ flashcard_id: cardId, mark });
      return { error: toError(error) };
    },
  };
}
