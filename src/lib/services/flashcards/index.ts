/**
 * Request-scoped Flashcard_Service wired to Supabase. Call from Server
 * Components, Server Actions and Route Handlers only.
 */

import { createClient } from "@/lib/supabase/server";
import { selectCardsForSession } from "@/lib/study/session";
import { createFlashcardService, type FlashcardService } from "./service";
import { createFlashcardStore } from "./supabase-store";

export function getFlashcardService(): FlashcardService {
  return createFlashcardService(createFlashcardStore(createClient()), {
    selectCardsForSession,
  });
}
