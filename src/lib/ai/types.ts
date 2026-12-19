/**
 * Shared AI assistant types and constants. No dependencies: safe to import
 * from server code, client components and tests.
 */

export const AI_TOOLS = ["summarize", "organize", "flashcards", "quiz", "reading", "explain"] as const;
export type AiTool = (typeof AI_TOOLS)[number];

export function isAiTool(value: unknown): value is AiTool {
  return typeof value === "string" && (AI_TOOLS as readonly string[]).includes(value);
}

/** R18.12, R18.13: the input is 1 to 100,000 characters after trimming. */
export const AI_INPUT_MAX = 100_000;
/** R18.10: stop waiting for the AI after 30 seconds. */
export const AI_TIMEOUT_MS = 30_000;

/** The source of an AI request: a page the student owns, OR pasted text. Exactly one is set. */
export interface AiInput {
  pageId?: string;
  text?: string;
}

// ---------------------------------------------------------------------------
// Results (what the tools return, after parsing and validating the model output)
// ---------------------------------------------------------------------------

/** R18.1 */
export interface SummaryResult {
  tool: "summarize";
  keyPoints: string[];
}

/** R18.2 */
export interface OrganizerResult {
  tool: "organize";
  /** Suggested subject name, or null when none fits. */
  subject: string | null;
  categories: string[];
  /** Suggested tag names (each 1-50 characters). */
  tags: string[];
  /** A structured version of the content, as Markdown (headings, lists). */
  structuredMarkdown: string;
}

export interface GeneratedCard {
  front: string;
  back: string;
}

/** R18.4 */
export interface FlashcardsResult {
  tool: "flashcards";
  cards: GeneratedCard[];
}

export interface QuizQuestion {
  question: string;
  /** 2 to 6 answer choices. */
  choices: string[];
  /** Index into `choices` of the correct answer. */
  answerIndex: number;
  explanation: string;
}

/** R18.6 */
export interface QuizResult {
  tool: "quiz";
  questions: QuizQuestion[];
}

/** R18.7 */
export interface ReadingResult {
  tool: "reading";
  arguments: string[];
  concepts: string[];
  definitions: { term: string; meaning: string }[];
  takeaways: string[];
}

/** R18.8 */
export interface ExplainResult {
  tool: "explain";
  explanation: string;
}

export type AiResult =
  | SummaryResult
  | OrganizerResult
  | FlashcardsResult
  | QuizResult
  | ReadingResult
  | ExplainResult;

// ---------------------------------------------------------------------------
// Provider port
// ---------------------------------------------------------------------------

export interface AiCompletionRequest {
  system: string;
  user: string;
  maxTokens?: number;
  /** Aborting must stop the request. */
  signal?: AbortSignal;
}

/** The only thing the app needs from an AI vendor: text in, text out. */
export interface AiProvider {
  complete(request: AiCompletionRequest): Promise<string>;
}

/** A provider failure. `timeout`: no answer in time (R18.10). `unavailable`: error or unreachable (R18.11). */
export class AiProviderError extends Error {
  readonly kind: "timeout" | "unavailable";
  constructor(kind: "timeout" | "unavailable", message: string) {
    super(message);
    this.name = "AiProviderError";
    this.kind = kind;
  }
}

// ---------------------------------------------------------------------------
// Apply / save operations (after the student accepts a result)
// ---------------------------------------------------------------------------

/** R18.3: apply accepted organizer suggestions to an owned page. Every field is optional; omitted = not accepted. */
export interface ApplyOrganizationRequest {
  pageId: string;
  /** Accepted subject name (an existing subject with that name, case-insensitive, is reused; otherwise one is created). */
  subject?: string | null;
  /** Accepted tag names (existing tags are reused, case-insensitive; others are created). */
  tags?: string[];
  /** Accepted structured content as Markdown; replaces the page content. */
  structuredMarkdown?: string | null;
}

export type PartOutcome =
  | { status: "applied" }
  | { status: "skipped" }
  | { status: "failed"; message: string };

export interface ApplyOrganizationOutcome {
  subject: PartOutcome;
  tags: { name: string; ok: boolean; message?: string }[];
  content: PartOutcome;
}

/** R18.5: save generated flashcards as one new deck. */
export interface SaveFlashcardsRequest {
  deckName: string;
  cards: GeneratedCard[];
}

export interface SaveFlashcardsOutcome {
  deckId: string;
  deckName: string;
  /** Number of cards saved into the deck. */
  saved: number;
  /** Cards that broke the flashcard constraints and were not saved (index into the request). */
  rejected: { index: number; message: string }[];
}

/** Error body of the /api/ai routes. */
export interface AiErrorBody {
  error: { code: string; message: string };
}
