/**
 * Shared Result type and structured error codes used by every domain service.
 *
 * Services return a `Result<T>` that is either `{ ok: true, value }` or
 * `{ ok: false, error }`. This keeps "deny and leave unchanged" behavior
 * explicit at the type level rather than relying on thrown exceptions.
 *
 * Requirements: Error Handling section (all services).
 */

export type ErrorCode =
  | "validation"
  | "not_found"
  | "not_authorized"
  | "conflict"
  | "locked"
  | "timeout"
  | "service_unavailable";

export interface AppError {
  code: ErrorCode;
  /** Short, human-readable message safe to surface to the student. */
  message: string;
  /** Optional field name for validation errors, to drive field-level UI. */
  field?: string;
}

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: AppError };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function err<T = never>(
  code: ErrorCode,
  message: string,
  field?: string
): Result<T> {
  return { ok: false, error: { code, message, field } };
}

export function isOk<T>(
  result: Result<T>
): result is { ok: true; value: T } {
  return result.ok;
}

export function isErr<T>(
  result: Result<T>
): result is { ok: false; error: AppError } {
  return !result.ok;
}

/** Default human-readable messages keyed by error code. */
const DEFAULT_MESSAGES: Record<ErrorCode, string> = {
  validation: "The information provided is not valid.",
  not_found: "The requested item could not be found.",
  not_authorized: "You are not authorized to perform this action.",
  conflict: "This change conflicts with another change.",
  locked: "This action is temporarily locked. Please try again later.",
  timeout: "The request took too long to complete.",
  service_unavailable: "The service is currently unavailable.",
};

export function messageForCode(code: ErrorCode): string {
  return DEFAULT_MESSAGES[code];
}
