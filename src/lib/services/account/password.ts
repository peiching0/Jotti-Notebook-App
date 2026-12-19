/**
 * Derives the credential actually sent to Supabase Auth.
 *
 * Requirements 1.1 and 21.3 allow passwords of up to 128 characters, but
 * Supabase Auth hashes with bcrypt and enforces a 72-byte limit. To honor the
 * full 8-128 range, the password is first reduced to a fixed-length digest
 * (SHA-256, base64url, 43 characters) and that digest is what Supabase stores
 * and verifies. The raw password is never sent to Supabase.
 *
 * Every path that sets or checks a password (register, sign-in, reset) must
 * go through this function. Server-only (uses Node crypto).
 */

import { createHash } from "node:crypto";

export function toAuthPassword(password: string): string {
  return createHash("sha256").update(password, "utf8").digest("base64url");
}
