/**
 * Request-scoped AI services wired to the real modules. Server-only.
 *
 * This is the only file that imports the AI gate, prompts, parser and
 * provider modules.
 */

import { createClient } from "@/lib/supabase/server";
import { markdownToDoc } from "@/lib/export/import";
import { checkAiInput } from "@/lib/ai/gate";
import { buildPrompt } from "@/lib/ai/prompts";
import { parseToolOutput } from "@/lib/ai/parse";
import { createAiProviderFromEnv } from "@/lib/ai/provider";
import { getEditorService } from "@/lib/services/editor";
import { getFlashcardService } from "@/lib/services/flashcards";
import { getSubjectService } from "@/lib/services/subjects";
import { getTagService } from "@/lib/services/tags";
import { createApplyService, type ApplyService } from "./apply";
import { createAiService, type AiService } from "./service";
import { createCurrentUserId, createPageReader } from "./supabase-store";

export function getAiService(): AiService {
  return createAiService({
    provider: createAiProviderFromEnv(),
    pages: createPageReader(createClient(), getEditorService()),
    checkAiInput,
    buildPrompt,
    parseToolOutput,
  });
}

export function getApplyService(): ApplyService {
  return createApplyService({
    subjects: getSubjectService(),
    tags: getTagService(),
    editor: getEditorService(),
    flashcards: getFlashcardService(),
    markdownToDoc,
    currentUserId: createCurrentUserId(createClient()),
  });
}
