/**
 * Account_Service: registration, sign-in/out, password reset, profile.
 *
 * Requirements: 1.1-1.7, 21.1-21.7.
 *
 * The service depends on small ports instead of the Supabase SDK so the rules
 * (lockout, generic credential errors, neutral reset message, single-use
 * reset code) can be exercised without a network. `createAccountService` is
 * wired to real Supabase clients in `./supabase-ports.ts`.
 *
 * Server-only: it handles passwords and writes `login_attempts`, which only
 * the service role can access.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { isLockedOut, type LoginAttempt, LOCKOUT_WINDOW_MS } from "./lockout";
import { toAuthPassword } from "./password";
import {
  normalizeEmail,
  validateEmail,
  validatePassword,
  validateProfileFields,
  type ProfileInput,
} from "./validation";

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

/** The subset of a Supabase auth error the service looks at. */
export interface AuthFailure {
  message: string;
  status?: number;
  code?: string;
}

export interface AuthPort {
  signUp(email: string, password: string): Promise<{
    userId: string | null;
    /** True when a session was established as part of sign-up. */
    hasSession: boolean;
    /** True when the provider hides a duplicate by returning no identities. */
    looksLikeExistingUser: boolean;
    error: AuthFailure | null;
  }>;
  signInWithPassword(
    email: string,
    password: string
  ): Promise<{ userId: string | null; error: AuthFailure | null }>;
  signOut(): Promise<{ error: AuthFailure | null }>;
  sendPasswordResetEmail(
    email: string,
    redirectTo: string
  ): Promise<{ error: AuthFailure | null }>;
  /** Consumes the single-use reset code and starts a recovery session. */
  exchangeResetCode(code: string): Promise<{ error: AuthFailure | null }>;
  updateCurrentUserPassword(password: string): Promise<{ error: AuthFailure | null }>;
  getCurrentUserId(): Promise<string | null>;
}

export interface LoginAttemptStore {
  /** Attempts for `email` at or after `since`. */
  recent(email: string, since: Date): Promise<LoginAttempt[]>;
  record(email: string, success: boolean, at: Date): Promise<void>;
}

export interface ProfileStore {
  /** Updates the caller's own profile; false when no row was updated. */
  update(userId: string, input: ProfileInput): Promise<{ updated: boolean }>;
}

export interface AccountServiceDeps {
  auth: AuthPort;
  attempts: LoginAttemptStore;
  profiles: ProfileStore;
  /** Absolute URL of the reset-password page, used in reset emails. */
  resetRedirectUrl: string;
  now?: () => Date;
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

export const INVALID_CREDENTIALS_MESSAGE = "Invalid email or password.";
export const LOCKED_MESSAGE =
  "Sign-in is temporarily locked after too many failed attempts. Please try again in a few minutes.";
export const EMAIL_IN_USE_MESSAGE = "That email address is already in use.";
export const RESET_REQUESTED_MESSAGE =
  "If an account exists for that email, reset instructions have been sent.";
export const INVALID_RESET_MESSAGE = "This reset link is invalid or has expired.";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isDuplicateEmailError(error: AuthFailure): boolean {
  return (
    error.code === "user_already_exists" ||
    error.code === "email_exists" ||
    /already (been )?registered|already exists/i.test(error.message)
  );
}

/** A 4xx other than rate limiting means the credentials were refused. */
function isCredentialRejection(error: AuthFailure): boolean {
  const status = error.status;
  return (
    error.code === "invalid_credentials" ||
    (typeof status === "number" && status >= 400 && status < 500 && status !== 429)
  );
}

const unavailable = <T>() =>
  err<T>(
    "service_unavailable",
    "We couldn't complete that request. Please try again."
  );

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export function createAccountService(deps: AccountServiceDeps) {
  const now = deps.now ?? (() => new Date());

  return {
    /**
     * R1.1-R1.3. Creates the account and establishes a session. Duplicate
     * emails are reported as such (R1.3).
     */
    async register(
      emailInput: string,
      password: string
    ): Promise<Result<{ userId: string }>> {
      const email = validateEmail(emailInput);
      if (!email.ok) return email;
      const pw = validatePassword(password);
      if (!pw.ok) return pw;

      const normalized = normalizeEmail(email.value);
      const authPassword = toAuthPassword(password);

      const signUp = await deps.auth.signUp(normalized, authPassword);
      if (signUp.error) {
        if (isDuplicateEmailError(signUp.error)) {
          return err("validation", EMAIL_IN_USE_MESSAGE, "email");
        }
        return unavailable();
      }
      if (signUp.looksLikeExistingUser) {
        return err("validation", EMAIL_IN_USE_MESSAGE, "email");
      }
      if (!signUp.userId) return unavailable();

      if (!signUp.hasSession) {
        // Sign-up succeeded but no session came with it. Establish one.
        const signIn = await deps.auth.signInWithPassword(normalized, authPassword);
        if (signIn.error || !signIn.userId) {
          return err(
            "service_unavailable",
            "Your account was created, but we couldn't sign you in. Please sign in."
          );
        }
      }
      return ok({ userId: signUp.userId });
    },

    /**
     * R1.4-R1.6. Rejects while locked out; otherwise authenticates. Every
     * credential failure returns the same message so account existence is not
     * revealed (R1.5).
     */
    async signIn(
      emailInput: string,
      password: string
    ): Promise<Result<{ userId: string }>> {
      const email = normalizeEmail(emailInput);
      const at = now();

      if (email.length > 0) {
        const since = new Date(at.getTime() - LOCKOUT_WINDOW_MS);
        let recent: LoginAttempt[];
        try {
          recent = await deps.attempts.recent(email, since);
        } catch {
          return unavailable();
        }
        if (isLockedOut(recent, at)) {
          return err("locked", LOCKED_MESSAGE);
        }
      }

      // Anything that cannot possibly match an account is a plain credential
      // failure, indistinguishable from a wrong password.
      const emailOk = validateEmail(email).ok;
      if (!emailOk || !validatePassword(password).ok) {
        // Only well-formed emails are used as lockout keys.
        if (emailOk) await safeRecord(deps.attempts, email, false, at);
        return err("not_authorized", INVALID_CREDENTIALS_MESSAGE);
      }

      const result = await deps.auth.signInWithPassword(
        email,
        toAuthPassword(password)
      );

      if (result.error || !result.userId) {
        if (result.error && !isCredentialRejection(result.error)) {
          return unavailable();
        }
        await safeRecord(deps.attempts, email, false, at);
        return err("not_authorized", INVALID_CREDENTIALS_MESSAGE);
      }

      await safeRecord(deps.attempts, email, true, at);
      return ok({ userId: result.userId });
    },

    /** R1.7. */
    async signOut(): Promise<Result<null>> {
      const { error } = await deps.auth.signOut();
      return error ? unavailable() : ok(null);
    },

    /**
     * R21.1-R21.2. A syntactically valid email always gets the same neutral
     * answer, whether or not an account exists.
     */
    async requestPasswordReset(emailInput: string): Promise<Result<string>> {
      const email = validateEmail(emailInput);
      if (!email.ok) return email;

      const { error } = await deps.auth.sendPasswordResetEmail(
        normalizeEmail(email.value),
        deps.resetRedirectUrl
      );
      // The provider does not reveal unknown emails, so any error here is a
      // delivery or availability problem rather than account existence.
      if (error) return unavailable();
      return ok(RESET_REQUESTED_MESSAGE);
    },

    /**
     * R21.3-R21.5. The password length is checked first so a too-short
     * password does not consume the single-use code. The code is then
     * exchanged (single use), and only then is the password changed.
     */
    async resetPassword(code: string, newPassword: string): Promise<Result<null>> {
      const pw = validatePassword(newPassword, "password");
      if (!pw.ok) return pw;

      if (code.trim().length === 0) {
        return err("validation", INVALID_RESET_MESSAGE, "token");
      }

      const exchange = await deps.auth.exchangeResetCode(code);
      if (exchange.error) {
        return isCredentialRejection(exchange.error)
          ? err("validation", INVALID_RESET_MESSAGE, "token")
          : unavailable();
      }

      const update = await deps.auth.updateCurrentUserPassword(
        toAuthPassword(newPassword)
      );
      // End the recovery session either way; the student signs in afresh.
      await deps.auth.signOut();
      if (update.error) return unavailable();
      return ok(null);
    },

    /** R21.6-R21.7. Validation failures leave the profile untouched. */
    async updateProfile(
      displayName: string,
      profileDetails: string
    ): Promise<Result<ProfileInput>> {
      const userId = await deps.auth.getCurrentUserId();
      if (!userId) {
        return err("not_authorized", "You need to sign in to update your profile.");
      }

      const parsed = validateProfileFields({ displayName, profileDetails });
      if (!parsed.ok) {
        const [field, message] = Object.entries(parsed.errors)[0];
        return err("validation", message ?? "Invalid profile.", field);
      }

      try {
        const { updated } = await deps.profiles.update(userId, parsed.value);
        if (!updated) return err("not_found", "Profile not found.");
      } catch {
        return unavailable();
      }
      return ok(parsed.value);
    },
  };
}

export type AccountService = ReturnType<typeof createAccountService>;

/** Recording an attempt must never turn a sign-in outcome into a crash. */
async function safeRecord(
  store: LoginAttemptStore,
  email: string,
  success: boolean,
  at: Date
): Promise<void> {
  try {
    await store.record(email, success, at);
  } catch {
    // Lockout bookkeeping is best effort once the outcome is decided.
  }
}
