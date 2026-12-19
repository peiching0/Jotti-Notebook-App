/**
 * Supabase-backed implementations of the Account_Service ports.
 * Server-only: `createLoginAttemptStore` needs the service-role client.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { LoginAttempt } from "./lockout";
import type {
  AuthFailure,
  AuthPort,
  LoginAttemptStore,
  ProfileStore,
} from "./service";

function toFailure(
  error: { message: string; status?: number; code?: string } | null
): AuthFailure | null {
  return error
    ? { message: error.message, status: error.status, code: error.code }
    : null;
}

/** `supabase` must be the cookie-bound client so sessions reach the browser. */
export function createAuthPort(supabase: SupabaseClient): AuthPort {
  return {
    async signUp(email, password) {
      const { data, error } = await supabase.auth.signUp({ email, password });
      const identities = data.user?.identities;
      return {
        userId: data.user?.id ?? null,
        hasSession: Boolean(data.session),
        // With email confirmation on, Supabase hides duplicates by returning
        // a user with no identities instead of an error.
        looksLikeExistingUser: Array.isArray(identities) && identities.length === 0,
        error: toFailure(error),
      };
    },

    async signInWithPassword(email, password) {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      return { userId: data.user?.id ?? null, error: toFailure(error) };
    },

    async signOut() {
      const { error } = await supabase.auth.signOut();
      return { error: toFailure(error) };
    },

    async sendPasswordResetEmail(email, redirectTo) {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo,
      });
      return { error: toFailure(error) };
    },

    async exchangeResetCode(code) {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      return { error: toFailure(error) };
    },

    async updateCurrentUserPassword(password) {
      const { error } = await supabase.auth.updateUser({ password });
      return { error: toFailure(error) };
    },

    async getCurrentUserId() {
      // getUser() validates the token with Supabase rather than trusting the
      // cookie contents.
      const { data } = await supabase.auth.getUser();
      return data.user?.id ?? null;
    },
  };
}

/** `admin` must be the service-role client: login_attempts has no client policies. */
export function createLoginAttemptStore(admin: SupabaseClient): LoginAttemptStore {
  return {
    async recent(email, since) {
      const { data, error } = await admin
        .from("login_attempts")
        .select("success, attempted_at")
        .eq("email", email)
        .gte("attempted_at", since.toISOString())
        .order("attempted_at", { ascending: false })
        .limit(50);
      if (error) throw new Error(error.message);
      return (data ?? []).map(
        (row: { success: boolean; attempted_at: string }): LoginAttempt => ({
          success: row.success,
          attemptedAt: new Date(row.attempted_at),
        })
      );
    },

    async record(email, success, at) {
      if (success) {
        // A success ends the failure streak; older rows no longer matter.
        await admin
          .from("login_attempts")
          .delete()
          .eq("email", email)
          .lt("attempted_at", at.toISOString());
      }
      const { error } = await admin.from("login_attempts").insert({
        email,
        success,
        attempted_at: at.toISOString(),
      });
      if (error) throw new Error(error.message);
    },
  };
}

/** `supabase` is the cookie-bound client, so RLS limits updates to the caller. */
export function createProfileStore(supabase: SupabaseClient): ProfileStore {
  return {
    async update(userId, input) {
      const { data, error } = await supabase
        .from("profiles")
        .update({
          display_name: input.displayName,
          profile_details: input.profileDetails,
        })
        .eq("id", userId)
        .select("id");
      if (error) throw new Error(error.message);
      return { updated: (data ?? []).length > 0 };
    },
  };
}
