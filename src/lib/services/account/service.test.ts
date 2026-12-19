import { describe, it, expect } from "vitest";
import {
  createAccountService,
  EMAIL_IN_USE_MESSAGE,
  INVALID_CREDENTIALS_MESSAGE,
  INVALID_RESET_MESSAGE,
  LOCKED_MESSAGE,
  RESET_REQUESTED_MESSAGE,
  type AccountServiceDeps,
  type AuthFailure,
} from "./service";
import { toAuthPassword } from "./password";
import { LOCKOUT_WINDOW_MS } from "./lockout";
import type { ProfileInput } from "./validation";

/** In-memory stand-ins for Supabase Auth, login_attempts and profiles. */
function makeWorld() {
  const clock = { now: new Date("2027-01-15T12:00:00Z") };
  const users = new Map<string, { id: string; password: string }>();
  const resetCodes = new Set<string>();
  const attempts: { email: string; success: boolean; at: Date }[] = [];
  const profileUpdates: { userId: string; input: ProfileInput }[] = [];
  const seenPasswords: string[] = [];
  const state = { signedInUser: null as string | null, recoveryUser: null as string | null };
  let nextId = 1;

  const reject = (code: string, status: number): AuthFailure => ({
    message: code,
    code,
    status,
  });

  const deps: AccountServiceDeps = {
    now: () => clock.now,
    resetRedirectUrl: "http://localhost:3000/reset-password",
    auth: {
      async signUp(email, password) {
        seenPasswords.push(password);
        if (users.has(email)) {
          return {
            userId: null,
            hasSession: false,
            looksLikeExistingUser: false,
            error: reject("user_already_exists", 422),
          };
        }
        const id = `user-${nextId++}`;
        users.set(email, { id, password });
        state.signedInUser = id;
        return { userId: id, hasSession: true, looksLikeExistingUser: false, error: null };
      },
      async signInWithPassword(email, password) {
        seenPasswords.push(password);
        const user = users.get(email);
        if (!user || user.password !== password) {
          return { userId: null, error: reject("invalid_credentials", 400) };
        }
        state.signedInUser = user.id;
        return { userId: user.id, error: null };
      },
      async signOut() {
        state.signedInUser = null;
        state.recoveryUser = null;
        return { error: null };
      },
      async sendPasswordResetEmail() {
        return { error: null };
      },
      async exchangeResetCode(code) {
        if (!resetCodes.delete(code)) return { error: reject("otp_expired", 403) };
        state.recoveryUser = [...users.values()][0].id;
        state.signedInUser = state.recoveryUser;
        return { error: null };
      },
      async updateCurrentUserPassword(password) {
        seenPasswords.push(password);
        const user = [...users.values()].find((u) => u.id === state.recoveryUser);
        if (!user) return { error: reject("not_authenticated", 401) };
        user.password = password;
        return { error: null };
      },
      async getCurrentUserId() {
        return state.signedInUser;
      },
    },
    attempts: {
      async recent(email, since) {
        return attempts
          .filter((a) => a.email === email && a.at >= since)
          .map((a) => ({ success: a.success, attemptedAt: a.at }));
      },
      async record(email, success, at) {
        attempts.push({ email, success, at });
      },
    },
    profiles: {
      async update(userId, input) {
        profileUpdates.push({ userId, input });
        return { updated: true };
      },
    },
  };

  return {
    deps,
    clock,
    users,
    resetCodes,
    attempts,
    profileUpdates,
    seenPasswords,
    state,
    advance(ms: number) {
      clock.now = new Date(clock.now.getTime() + ms);
    },
  };
}

const GOOD_PASSWORD = "correct horse battery";

async function registered(world = makeWorld()) {
  const service = createAccountService(world.deps);
  const result = await service.register("Student@Example.com", GOOD_PASSWORD);
  expect(result.ok).toBe(true);
  await service.signOut();
  return { world, service };
}

describe("register (R1.1-R1.3)", () => {
  it("creates an account and normalizes the email", async () => {
    const world = makeWorld();
    const service = createAccountService(world.deps);
    const result = await service.register("  Student@Example.com ", GOOD_PASSWORD);
    expect(result.ok).toBe(true);
    expect(world.users.has("student@example.com")).toBe(true);
  });

  it("rejects an already-registered email with an 'in use' message", async () => {
    const { service } = await registered();
    const result = await service.register("student@example.com", GOOD_PASSWORD);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "validation", field: "email", message: EMAIL_IN_USE_MESSAGE },
    });
  });

  it("also detects the provider's hidden-duplicate response", async () => {
    const world = makeWorld();
    world.deps.auth.signUp = async () => ({
      userId: "fake",
      hasSession: false,
      looksLikeExistingUser: true,
      error: null,
    });
    const result = await createAccountService(world.deps).register(
      "a@example.com",
      GOOD_PASSWORD
    );
    expect(result).toMatchObject({ ok: false, error: { message: EMAIL_IN_USE_MESSAGE } });
  });

  it("rejects malformed email and out-of-range passwords without calling the provider", async () => {
    const world = makeWorld();
    const service = createAccountService(world.deps);
    const cases: [string, string, string][] = [
      ["not-an-email", GOOD_PASSWORD, "email"],
      [`${"a".repeat(250)}@example.com`, GOOD_PASSWORD, "email"],
      ["a@example.com", "short", "password"],
      ["a@example.com", "x".repeat(129), "password"],
    ];
    for (const [email, password, field] of cases) {
      const result = await service.register(email, password);
      expect(result).toMatchObject({ ok: false, error: { code: "validation", field } });
    }
    expect(world.seenPasswords).toEqual([]);
  });

  it("accepts the 8 and 128 character boundaries, including more than 72 bytes", async () => {
    const world = makeWorld();
    const service = createAccountService(world.deps);
    expect((await service.register("a@example.com", "12345678")).ok).toBe(true);
    expect((await service.register("b@example.com", "p".repeat(128))).ok).toBe(true);
  });

  it("never sends the raw password to the provider", async () => {
    const world = makeWorld();
    const service = createAccountService(world.deps);
    await service.register("a@example.com", "p".repeat(128));
    expect(world.seenPasswords).toEqual([toAuthPassword("p".repeat(128))]);
    expect(world.seenPasswords[0]).toHaveLength(43);
  });
});

describe("signIn (R1.4-R1.6)", () => {
  it("signs in with correct credentials", async () => {
    const { service } = await registered();
    const result = await service.signIn("STUDENT@example.com", GOOD_PASSWORD);
    expect(result.ok).toBe(true);
  });

  it("returns the same generic error for a wrong password and an unknown email", async () => {
    const { service } = await registered();
    const wrongPassword = await service.signIn("student@example.com", "wrong password");
    const unknownEmail = await service.signIn("nobody@example.com", "wrong password");
    expect(wrongPassword).toEqual(unknownEmail);
    expect(wrongPassword).toMatchObject({
      ok: false,
      error: { message: INVALID_CREDENTIALS_MESSAGE },
    });
  });

  it("treats malformed credentials like any other credential failure", async () => {
    const { service } = await registered();
    const result = await service.signIn("not-an-email", "x");
    expect(result).toMatchObject({
      ok: false,
      error: { message: INVALID_CREDENTIALS_MESSAGE },
    });
  });

  it("locks after 5 consecutive failures, even for the correct password", async () => {
    const { service } = await registered();
    for (let i = 0; i < 5; i++) {
      const failed = await service.signIn("student@example.com", "wrong password");
      expect(failed).toMatchObject({ ok: false, error: { code: "not_authorized" } });
    }
    const locked = await service.signIn("student@example.com", GOOD_PASSWORD);
    expect(locked).toMatchObject({
      ok: false,
      error: { code: "locked", message: LOCKED_MESSAGE },
    });
  });

  it("does not lock after 4 failures", async () => {
    const { service } = await registered();
    for (let i = 0; i < 4; i++) {
      await service.signIn("student@example.com", "wrong password");
    }
    expect((await service.signIn("student@example.com", GOOD_PASSWORD)).ok).toBe(true);
  });

  it("only counts consecutive failures: a success resets the streak", async () => {
    const { service } = await registered();
    for (let i = 0; i < 4; i++) {
      await service.signIn("student@example.com", "wrong password");
    }
    await service.signIn("student@example.com", GOOD_PASSWORD);
    for (let i = 0; i < 4; i++) {
      await service.signIn("student@example.com", "wrong password");
    }
    expect((await service.signIn("student@example.com", GOOD_PASSWORD)).ok).toBe(true);
  });

  it("lifts the lock once the failures fall outside the 15-minute window", async () => {
    const { world, service } = await registered();
    for (let i = 0; i < 5; i++) {
      await service.signIn("student@example.com", "wrong password");
    }
    world.advance(LOCKOUT_WINDOW_MS - 1000);
    expect(await service.signIn("student@example.com", GOOD_PASSWORD)).toMatchObject({
      error: { code: "locked" },
    });
    world.advance(2000);
    expect((await service.signIn("student@example.com", GOOD_PASSWORD)).ok).toBe(true);
  });

  it("tracks lockout per email address", async () => {
    const { world, service } = await registered();
    await createAccountService(world.deps).register("other@example.com", GOOD_PASSWORD);
    for (let i = 0; i < 5; i++) {
      await service.signIn("student@example.com", "wrong password");
    }
    expect((await service.signIn("other@example.com", GOOD_PASSWORD)).ok).toBe(true);
  });

  it("reports provider outages as unavailable and does not count them as failures", async () => {
    const { world, service } = await registered();
    const original = world.deps.auth.signInWithPassword;
    world.deps.auth.signInWithPassword = async () => ({
      userId: null,
      error: { message: "boom", status: 503 },
    });
    const result = await service.signIn("student@example.com", GOOD_PASSWORD);
    expect(result).toMatchObject({ ok: false, error: { code: "service_unavailable" } });
    expect(world.attempts).toHaveLength(0);
    world.deps.auth.signInWithPassword = original;
  });
});

describe("signOut (R1.7)", () => {
  it("ends the session", async () => {
    const { world, service } = await registered();
    await service.signIn("student@example.com", GOOD_PASSWORD);
    expect(world.state.signedInUser).not.toBeNull();
    expect((await service.signOut()).ok).toBe(true);
    expect(world.state.signedInUser).toBeNull();
  });
});

describe("password reset (R21.1-R21.5)", () => {
  it("gives the same neutral answer whether or not the account exists", async () => {
    const { service } = await registered();
    const known = await service.requestPasswordReset("student@example.com");
    const unknown = await service.requestPasswordReset("nobody@example.com");
    expect(known).toEqual(unknown);
    expect(known).toEqual({ ok: true, value: RESET_REQUESTED_MESSAGE });
  });

  it("rejects a syntactically invalid email", async () => {
    const { service } = await registered();
    expect(await service.requestPasswordReset("nope")).toMatchObject({
      ok: false,
      error: { code: "validation", field: "email" },
    });
  });

  it("changes the password with a valid code, and the code works only once", async () => {
    const { world, service } = await registered();
    world.resetCodes.add("code-1");

    const first = await service.resetPassword("code-1", "brand new password");
    expect(first.ok).toBe(true);

    const second = await service.resetPassword("code-1", "another password");
    expect(second).toMatchObject({
      ok: false,
      error: { code: "validation", field: "token", message: INVALID_RESET_MESSAGE },
    });

    expect((await service.signIn("student@example.com", "brand new password")).ok).toBe(true);
    expect(
      (await service.signIn("student@example.com", GOOD_PASSWORD)).ok
    ).toBe(false);
  });

  it("rejects an invalid or expired code without changing the password", async () => {
    const { service } = await registered();
    const result = await service.resetPassword("bogus", "brand new password");
    expect(result).toMatchObject({ ok: false, error: { message: INVALID_RESET_MESSAGE } });
    expect((await service.signIn("student@example.com", GOOD_PASSWORD)).ok).toBe(true);
  });

  it("rejects out-of-range passwords without consuming the code", async () => {
    const { world, service } = await registered();
    world.resetCodes.add("code-2");
    for (const bad of ["short", "x".repeat(129)]) {
      expect(await service.resetPassword("code-2", bad)).toMatchObject({
        ok: false,
        error: { code: "validation", field: "password" },
      });
    }
    expect(world.resetCodes.has("code-2")).toBe(true);
    expect((await service.resetPassword("code-2", "long enough password")).ok).toBe(true);
  });
});

describe("updateProfile (R21.6-R21.7)", () => {
  it("stores trimmed values for a signed-in student", async () => {
    const { world, service } = await registered();
    await service.signIn("student@example.com", GOOD_PASSWORD);
    const result = await service.updateProfile("  Sam  ", "  loves bio  ");
    expect(result).toEqual({
      ok: true,
      value: { displayName: "Sam", profileDetails: "loves bio" },
    });
    expect(world.profileUpdates).toHaveLength(1);
  });

  it("rejects invalid values and leaves the profile unchanged", async () => {
    const { world, service } = await registered();
    await service.signIn("student@example.com", GOOD_PASSWORD);
    const cases: [string, string, string][] = [
      ["", "ok", "displayName"],
      ["   ", "ok", "displayName"],
      ["x".repeat(101), "ok", "displayName"],
      ["Sam", "y".repeat(501), "profileDetails"],
    ];
    for (const [name, details, field] of cases) {
      expect(await service.updateProfile(name, details)).toMatchObject({
        ok: false,
        error: { code: "validation", field },
      });
    }
    expect(world.profileUpdates).toHaveLength(0);
  });

  it("accepts empty details and the exact length limits", async () => {
    const { service } = await registered();
    await service.signIn("student@example.com", GOOD_PASSWORD);
    expect((await service.updateProfile("n".repeat(100), "")).ok).toBe(true);
    expect((await service.updateProfile("Sam", "d".repeat(500))).ok).toBe(true);
  });

  it("requires a signed-in student", async () => {
    const { service } = await registered();
    expect(await service.updateProfile("Sam", "")).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
  });
});
