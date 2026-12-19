/**
 * Parsing and validation of raw AI model output (Requirement 18).
 *
 * The model is never trusted: unknown or missing fields are dropped or
 * rejected, strings are trimmed and length-capped, arrays are length-capped.
 * Everything here is pure and never throws.
 */

import { err, ok, type Result } from "../core/result";
import type {
  AiResult,
  AiTool,
  ExplainResult,
  FlashcardsResult,
  GeneratedCard,
  OrganizerResult,
  QuizQuestion,
  QuizResult,
  ReadingResult,
  SummaryResult,
} from "./types";

export const UNUSABLE_MESSAGE =
  "The AI returned an answer that couldn't be used. Please try again.";

// Limits (see Requirement 18, 7.3 and 12).
const KEY_POINT_MAX_CHARS = 500;
const KEY_POINT_MAX_ITEMS = 15;
const SUBJECT_MAX = 100;
const CATEGORY_MAX = 100;
const CATEGORY_MAX_ITEMS = 10;
const TAG_MAX = 50;
const TAG_MAX_ITEMS = 10;
const MARKDOWN_MAX = 100_000;
const CARD_TEXT_MAX = 1000;
const CARD_MAX_ITEMS = 50;
const QUESTION_MAX = 500;
const CHOICE_MAX = 300;
const CHOICES_MIN = 2;
const CHOICES_MAX = 6;
const EXPLANATION_MAX = 1000;
const QUIZ_MAX_ITEMS = 20;
const READING_LIST_MAX_ITEMS = 15;
const READING_ITEM_MAX = 500;
const TERM_MAX = 200;
const MEANING_MAX = 1000;
const DEFINITIONS_MAX_ITEMS = 20;
const EXPLAIN_MAX = 5000;

const MAX_BRACE_STARTS = 50;

function unusable<T>(): Result<T> {
  return err("service_unavailable", UNUSABLE_MESSAGE);
}

// ---------------------------------------------------------------------------
// JSON extraction
// ---------------------------------------------------------------------------

function tryParse(text: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return null;
  }
}

/** Index of the "}" that balances the "{" at `start`, or -1. String-aware. */
function findBalancedEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function firstBalancedObject(text: string): unknown | null {
  let from = 0;
  for (let attempts = 0; attempts < MAX_BRACE_STARTS; attempts++) {
    const start = text.indexOf("{", from);
    if (start === -1) return null;
    const end = findBalancedEnd(text, start);
    if (end !== -1) {
      const parsed = tryParse(text.slice(start, end + 1));
      if (parsed !== null) return parsed.value;
    }
    from = start + 1;
  }
  return null;
}

/**
 * Pull the JSON value out of raw model text: strict JSON, or JSON inside a
 * ```json fenced block, or the first balanced {...} object found in prose.
 * Returns null if none parses.
 */
export function extractJson(raw: string): unknown | null {
  if (typeof raw !== "string") return null;
  try {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;

    const strict = tryParse(trimmed);
    if (strict !== null) return strict.value;

    const fence = /```[a-zA-Z0-9_-]*[ \t]*\r?\n?([\s\S]*?)```/g;
    let match: RegExpExecArray | null;
    while ((match = fence.exec(trimmed)) !== null) {
      const body = match[1].trim();
      const parsed = tryParse(body);
      if (parsed !== null) return parsed.value;
      const inner = firstBalancedObject(body);
      if (inner !== null) return inner;
    }

    return firstBalancedObject(trimmed);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Small validation helpers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Cut to at most `max` UTF-16 units without splitting a surrogate pair. */
function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut.trimEnd();
}

/** Trimmed non-empty string, truncated to `max`; null otherwise. */
function cleanString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return truncate(trimmed, max);
}

function cleanStringList(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value as unknown[]) {
    if (out.length >= maxItems) break;
    const s = cleanString(item, maxLen);
    if (s !== null) out.push(s);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Per-tool parsers (each returns null when the output is unusable)
// ---------------------------------------------------------------------------

function parseSummary(obj: Record<string, unknown>): SummaryResult | null {
  const keyPoints = cleanStringList(obj.keyPoints, KEY_POINT_MAX_ITEMS, KEY_POINT_MAX_CHARS);
  if (keyPoints.length === 0) return null;
  return { tool: "summarize", keyPoints };
}

/** Remove ``` fences and neutralize HTML-like tags so the Markdown is safe to import. */
function sanitizeMarkdown(markdown: string): string {
  const withoutFenceLines = markdown
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("```"))
    .join("\n");
  return withoutFenceLines
    .replace(/`{3,}/g, "")
    .replace(/<(?=[a-zA-Z/!?])/g, "&lt;")
    .trim();
}

function parseOrganize(obj: Record<string, unknown>): OrganizerResult | null {
  if (typeof obj.structuredMarkdown !== "string") return null;
  const structuredMarkdown = sanitizeMarkdown(obj.structuredMarkdown.trim());
  if (structuredMarkdown.length === 0 || structuredMarkdown.length > MARKDOWN_MAX) return null;

  const subject = cleanString(obj.subject, SUBJECT_MAX);
  const categories = cleanStringList(obj.categories, CATEGORY_MAX_ITEMS, CATEGORY_MAX);

  const tags: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(obj.tags)) {
    for (const item of obj.tags as unknown[]) {
      if (tags.length >= TAG_MAX_ITEMS) break;
      if (typeof item !== "string") continue;
      const tag = item.trim();
      if (tag.length < 1 || tag.length > TAG_MAX) continue;
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      tags.push(tag);
    }
  }

  return { tool: "organize", subject, categories, tags, structuredMarkdown };
}

function parseFlashcards(obj: Record<string, unknown>): FlashcardsResult | null {
  if (!Array.isArray(obj.cards)) return null;
  const cards: GeneratedCard[] = [];
  for (const item of obj.cards as unknown[]) {
    if (cards.length >= CARD_MAX_ITEMS) break;
    if (!isRecord(item)) continue;
    if (typeof item.front !== "string" || typeof item.back !== "string") continue;
    const front = item.front.trim();
    const back = item.back.trim();
    if (front.length < 1 || front.length > CARD_TEXT_MAX) continue;
    if (back.length < 1 || back.length > CARD_TEXT_MAX) continue;
    cards.push({ front, back });
  }
  if (cards.length === 0) return null;
  return { tool: "flashcards", cards };
}

function parseQuestion(item: unknown): QuizQuestion | null {
  if (!isRecord(item)) return null;
  const question = cleanString(item.question, QUESTION_MAX);
  if (question === null) return null;
  if (!Array.isArray(item.choices)) return null;

  const rawChoices = item.choices as unknown[];
  const answer = item.answerIndex;
  if (typeof answer !== "number" || !Number.isInteger(answer)) return null;
  if (answer < 0 || answer >= rawChoices.length) return null;

  // Keep the original positions so answerIndex can be remapped after filtering.
  const choices: string[] = [];
  let newAnswerIndex = -1;
  for (let i = 0; i < rawChoices.length; i++) {
    if (choices.length >= CHOICES_MAX) break;
    const choice = cleanString(rawChoices[i], CHOICE_MAX);
    if (choice === null) continue;
    if (i === answer) newAnswerIndex = choices.length;
    choices.push(choice);
  }
  if (choices.length < CHOICES_MIN || newAnswerIndex < 0) return null;

  const explanation = cleanString(item.explanation, EXPLANATION_MAX) ?? "";
  return { question, choices, answerIndex: newAnswerIndex, explanation };
}

function parseQuiz(obj: Record<string, unknown>): QuizResult | null {
  if (!Array.isArray(obj.questions)) return null;
  const questions: QuizQuestion[] = [];
  for (const item of obj.questions as unknown[]) {
    if (questions.length >= QUIZ_MAX_ITEMS) break;
    const q = parseQuestion(item);
    if (q !== null) questions.push(q);
  }
  if (questions.length === 0) return null;
  return { tool: "quiz", questions };
}

function parseReading(obj: Record<string, unknown>): ReadingResult | null {
  const args = cleanStringList(obj.arguments, READING_LIST_MAX_ITEMS, READING_ITEM_MAX);
  const concepts = cleanStringList(obj.concepts, READING_LIST_MAX_ITEMS, READING_ITEM_MAX);
  const takeaways = cleanStringList(obj.takeaways, READING_LIST_MAX_ITEMS, READING_ITEM_MAX);

  const definitions: { term: string; meaning: string }[] = [];
  if (Array.isArray(obj.definitions)) {
    for (const item of obj.definitions as unknown[]) {
      if (definitions.length >= DEFINITIONS_MAX_ITEMS) break;
      if (!isRecord(item)) continue;
      const term = cleanString(item.term, TERM_MAX);
      const meaning = cleanString(item.meaning, MEANING_MAX);
      if (term === null || meaning === null) continue;
      definitions.push({ term, meaning });
    }
  }

  if (args.length + concepts.length + definitions.length + takeaways.length === 0) return null;
  return { tool: "reading", arguments: args, concepts, definitions, takeaways };
}

function parseExplain(obj: Record<string, unknown>): ExplainResult | null {
  const explanation = cleanString(obj.explanation, EXPLAIN_MAX);
  if (explanation === null) return null;
  return { tool: "explain", explanation };
}

function parseByTool(tool: AiTool, obj: Record<string, unknown>): AiResult | null {
  switch (tool) {
    case "summarize":
      return parseSummary(obj);
    case "organize":
      return parseOrganize(obj);
    case "flashcards":
      return parseFlashcards(obj);
    case "quiz":
      return parseQuiz(obj);
    case "reading":
      return parseReading(obj);
    case "explain":
      return parseExplain(obj);
    default:
      return null;
  }
}

/**
 * Parse and validate the model's raw output for a tool. On unusable output
 * returns a service_unavailable error. Never throws.
 */
export function parseToolOutput(tool: AiTool, raw: string): Result<AiResult> {
  try {
    const json = extractJson(raw);
    if (!isRecord(json)) return unusable();
    const result = parseByTool(tool, json);
    return result === null ? unusable() : ok(result);
  } catch {
    return unusable();
  }
}
