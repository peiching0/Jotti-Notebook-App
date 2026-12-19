/**
 * AI input gate (R18.12, R18.13, R18.14). Pure: no I/O. The AI service runs
 * this before it touches the provider, so rejected input never reaches the
 * AI and never changes any stored data.
 */

import { err, ok, type Result } from "@/lib/core/result";
import { AI_INPUT_MAX } from "./types";

export const AI_INPUT_EMPTY_MESSAGE =
  "Enter some text for the AI to work with. Non-empty input is required.";
export const AI_INPUT_TOO_LONG_MESSAGE = "The input is longer than the 100,000 character limit.";
export const AI_INPUT_NOT_TEXT_MESSAGE = "Non-empty input is required.";

/** True when a trimmed length is within 1..AI_INPUT_MAX inclusive. */
export function isWithinAiLimit(trimmedLength: number): boolean {
  return Number.isInteger(trimmedLength) && trimmedLength >= 1 && trimmedLength <= AI_INPUT_MAX;
}

/**
 * Trims the input and checks it is 1 to 100,000 characters. Returns the
 * trimmed text. Length counts UTF-16 code units, like `String.length`
 * (so an emoji outside the BMP counts as 2).
 */
export function checkAiInput(raw: unknown): Result<string> {
  if (typeof raw !== "string") {
    return err("validation", AI_INPUT_NOT_TEXT_MESSAGE, "input");
  }
  const text = raw.trim();
  if (text.length === 0) {
    return err("validation", AI_INPUT_EMPTY_MESSAGE, "input");
  }
  if (!isWithinAiLimit(text.length)) {
    return err("validation", AI_INPUT_TOO_LONG_MESSAGE, "input");
  }
  return ok(text);
}
