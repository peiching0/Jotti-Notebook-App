/**
 * Account field validation (pure).
 *
 * Requirements: 1.2 (email <= 254 and syntactically valid, password 8-128),
 * 21.1, 21.4, 21.6, 21.7.
 *
 * Passwords are measured as typed, not trimmed: leading and trailing spaces
 * are legitimate password characters and the requirements only constrain the
 * length. Lengths count Unicode code points.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { validateTrimmedLength } from "@/lib/core/validation";

export const EMAIL_MAX_LENGTH = 254;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
export const DISPLAY_NAME_MAX_LENGTH = 100;
export const PROFILE_DETAILS_MAX_LENGTH = 500;

const LOCAL_PART_MAX_LENGTH = 64;

// Dot-atom local part and a dotted domain of letters, digits and hyphens.
const EMAIL_PATTERN =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/** True when the (already trimmed) value is a syntactically valid email. */
export function isSyntacticEmail(value: string): boolean {
  if (value.length === 0 || value.length > EMAIL_MAX_LENGTH) return false;
  if (!EMAIL_PATTERN.test(value)) return false;
  const local = value.slice(0, value.lastIndexOf("@"));
  return (
    local.length <= LOCAL_PART_MAX_LENGTH &&
    !local.startsWith(".") &&
    !local.endsWith(".") &&
    !local.includes("..")
  );
}

/** Trim and validate an email. Returns the trimmed (not lowercased) value. */
export function validateEmail(raw: string): Result<string> {
  const trimmed = raw.trim();
  if (trimmed.length > EMAIL_MAX_LENGTH) {
    return err(
      "validation",
      `Email must be at most ${EMAIL_MAX_LENGTH} characters.`,
      "email"
    );
  }
  if (!isSyntacticEmail(trimmed)) {
    return err("validation", "Enter a valid email address.", "email");
  }
  return ok(trimmed);
}

/** Canonical form used as the lockout key and for account lookup. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Number of Unicode code points in a string. */
export function codePointLength(value: string): number {
  let count = 0;
  for (const _ of value) count++;
  return count;
}

export function isPasswordLengthValid(raw: string): boolean {
  const length = codePointLength(raw);
  return length >= PASSWORD_MIN_LENGTH && length <= PASSWORD_MAX_LENGTH;
}

/** Validate a password's length (8-128). The value is returned unchanged. */
export function validatePassword(raw: string, field = "password"): Result<string> {
  if (!isPasswordLengthValid(raw)) {
    return err(
      "validation",
      `Password must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`,
      field
    );
  }
  return ok(raw);
}

export type FieldErrors = Partial<Record<string, string>>;

/** All registration field errors at once, for field-level UI (R1.2). */
export function validateRegistrationFields(input: {
  email: string;
  password: string;
}): FieldErrors {
  const errors: FieldErrors = {};
  const email = validateEmail(input.email);
  if (!email.ok) errors.email = email.error.message;
  const password = validatePassword(input.password);
  if (!password.ok) errors.password = password.error.message;
  return errors;
}

export interface ProfileInput {
  displayName: string;
  profileDetails: string;
}

/** Validate profile fields; both are trimmed (R21.6, R21.7). */
export function validateProfileFields(
  input: ProfileInput
): { ok: true; value: ProfileInput } | { ok: false; errors: FieldErrors } {
  const errors: FieldErrors = {};

  const name = validateTrimmedLength(
    input.displayName,
    "Display name",
    1,
    DISPLAY_NAME_MAX_LENGTH
  );
  if (!name.ok) errors.displayName = name.error.message;

  const details = validateTrimmedLength(
    input.profileDetails,
    "Profile details",
    0,
    PROFILE_DETAILS_MAX_LENGTH
  );
  if (!details.ok) errors.profileDetails = details.error.message;

  if (!name.ok || !details.ok) return { ok: false, errors };
  return {
    ok: true,
    value: { displayName: name.value, profileDetails: details.value },
  };
}
