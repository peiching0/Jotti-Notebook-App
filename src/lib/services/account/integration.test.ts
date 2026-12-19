/**
 * Integration tests: register / sign-in / sign-out, protected-route redirect,
 * and password-reset email issuance.
 *
 * Requirements: 1.1, 1.4, 1.7, 1.8, 21.2 (and 21.1 for the neutral reset reply).
 *
 * IMPORTANT: these tests run against an IN-MEMORY FAKE of Supabase Auth (users,
 * sessions, outbound reset emails) and of the login_attempts store. They do not
 * talk to a live Supabase project. The real `createAccountService`, the real
 * middleware (`src/middleware.ts`, with `@supabase/ssr` replaced by a client
 * backed by the fake session), the real `decideAuthAccess` / `safeNextPath`
 * and the real server actions (`src/app/(auth)/actions.ts`, with
 * `next/navigation` redirect replaced by a throw) are all exercised.
 *
 * Time bounds (R1.1, R1.4: 5 s, R1.7: 2 s) are checked with an injected clock
 * that the fake provider advances by a fixed latency on every call. This proves
 * the service makes a bounded number of provider round trips and adds no waits
 * of its own. The service itself has no timeout.
 *
 * Still needing a live Supabase project (not asserted here):
 *   - real wall-clock latency of GoTrue sign-up / sign-in / sign-out;
 *   - that GoTrue actually delivers the reset email and that a real recovery
 *     link/code works (the fake only records that an email was requested);
 *   - that GoTrue's sign-up for an unregistered reset address stays silent
 *     (the fake mimics this documented behavior);
 *   - cookie issuance/refresh by `@supabase/ssr` and `auth.getUser()` token
 *     validation in the middleware.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// ---------------------------------------------------------------------------
// Module mocks (hoisted): middleware's Supabase client, next/navigation, and
// the account-service accessor used by the server actions.
// ---------------------------------------------------------------------------
const hooks = vi.hoisted(() => ({
  currentUserId: (): string | null => null,
  getUserThrows: false,
  service: null as unknown,
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => {
        if (hooks.getUserThrows) throw new Error("network");
        const id = hooks.currentUserId();
        return { data: { user: id ? { id } : null } };
      },
    },
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`);
  },
}));

vi.mock("@/lib/services/account", () => ({
  getAccountService: () => hooks.service,
}));

import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { decideAuthAccess, safeNextPath } from "@/lib/auth/routes";
import {
  createAccountService,
  RESET_REQUESTED_MESSAGE,
  INVALID_CREDENTIALS_MESSAGE,
  EMAIL_IN_USE_MESSAGE,
  type AccountServiceDeps,
  type AuthFailure,
} from "./service";
import { signInAction, signOutAction } from "@/app/(auth)/actions";

// ---------------------------------------------------------------------------
// In-memory fake of Supabase Auth + login_attempts
// ---------------------------------------------------------------------------
const LATENCY_MS = 40; // simulated provider round trip

interface SentEmail {
  to: string;
  redirectTo: string;
  code: string;
}

function makeWorld(options: { signUpCreatesSession?: boolean } = {}) {
  const signUpCreatesSession = options.signUpCreatesSession ?? true;
  const clock = { ms: Date.UTC(2027, 0, 15, 12, 0, 0) };
  const users = new Map<string, { id: string; password: string }>();
  const emails: SentEmail[] = [];
  const resetCodes = new Map<string, string>(); // code -> email
  const attempts: { email: string; success: boolean; at: Date }[] = [];
  const state = {
    session: null as string | null,
    providerCalls: 0,
    recovery: null as string | null,
  };
  let nextId = 1;
  let nextCode = 1;

  const tick = () => {
    clock.ms += LATENCY_MS;
    state.providerCalls++;
  };
  const reject = (code: string, status: number): AuthFailure => ({
    message: code,
    code,
    status,
  });

  const deps: AccountServiceDeps = {
    now: () => new Date(clock.ms),
    resetRedirectUrl: "http://localhost:3000/reset-password",
    auth: {
      async signUp(email, password) {
        tick();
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
        if (signUpCreatesSession) state.session = id;
        return {
          userId: id,
          hasSession: signUpCreatesSession,
          looksLikeExistingUser: false,
          error: null,
        };
      },
      async signInWithPassword(email, password) {
        tick();
        const user = users.get(email);
        if (!user || user.password !== password) {
          return { userId: null, error: reject("invalid_credentials", 400) };
        }
        state.session = user.id;
        return { userId: user.id, error: null };
      },
      async signOut() {
        tick();
        state.session = null;
        state.recovery = null;
        return { error: null };
      },
      async sendPasswordResetEmail(email, redirectTo) {
        tick();
        // Like GoTrue: silent success for unknown addresses, email only for
        // registered ones.
        if (users.has(email)) {
          const code = `code-${nextCode++}`;
          resetCodes.set(code, email);
          emails.push({ to: email, redirectTo, code });
        }
        return { error: null };
      },
      async exchangeResetCode(code) {
        tick();
        const email = resetCodes.get(code);
        if (!email) return { error: reject("otp_expired", 403) };
        resetCodes.delete(code); // single use
        state.recovery = users.get(email)!.id;
        state.session = state.recovery;
        return { error: null };
      },
      async updateCurrentUserPassword(password) {
        tick();
        const user = [...users.values()].find((u) => u.id === state.recovery);
        if (!user) return { error: reject("not_authenticated", 401) };
        user.password = password;
        return { error: null };
      },
      async getCurrentUserId() {
        return state.session;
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
    profiles: { async update() { return { updated: true }; } },
  };

  const service = createAccountService(deps);

  // Wire the module mocks to this world.
  hooks.currentUserId = () => state.session;
  hooks.service = service;

  return { service, deps, clock, users, emails, state, attempts };
}

const EMAIL = "student@example.com";
const PASSWORD = "correct horse battery";

/** Run a request through the real middleware and summarise the outcome. */
async function visit(path: string) {
  const res = await middleware(new NextRequest(`http://localhost:3000${path}`));
  const location = res.headers.get("location");
  return {
    status: res.status,
    location: location ? new URL(location) : null,
    passedThrough: res.headers.get("x-middleware-next") === "1",
  };
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://fake.supabase.local");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  hooks.getUserThrows = false;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------
// Registration, sign-in, sign-out (R1.1, R1.4, R1.7)
// ---------------------------------------------------------------------------
describe("register, sign-in and sign-out", () => {
  it("R1.1: registering creates the account and a session within 5 seconds", async () => {
    const w = makeWorld();
    const start = w.clock.ms;

    const result = await w.service.register(EMAIL, PASSWORD);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(w.state.session).toBe(result.value.userId);
    expect(w.users.has(EMAIL)).toBe(true);
    expect(w.clock.ms - start).toBeLessThanOrEqual(5000);
  });

  it("R1.1: when sign-up returns no session, registering signs in and stays within 5 seconds", async () => {
    const w = makeWorld({ signUpCreatesSession: false });
    const start = w.clock.ms;

    const result = await w.service.register(EMAIL, PASSWORD);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(w.state.session).toBe(result.value.userId);
    expect(w.state.providerCalls).toBe(2); // signUp + signIn, nothing more
    expect(w.clock.ms - start).toBeLessThanOrEqual(5000);
  });

  it("R1.1: the email is stored normalized and the raw password never reaches the provider", async () => {
    const w = makeWorld();
    await w.service.register("  Student@Example.COM ", PASSWORD);

    expect(w.users.has(EMAIL)).toBe(true);
    expect(w.users.get(EMAIL)!.password).not.toBe(PASSWORD);
  });

  it("R1.3: registering an already registered email is rejected and creates nothing", async () => {
    const w = makeWorld();
    await w.service.register(EMAIL, PASSWORD);
    const sessionBefore = w.state.session;

    const again = await w.service.register(EMAIL, "another password");

    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.error.message).toBe(EMAIL_IN_USE_MESSAGE);
    expect(w.users.size).toBe(1);
    expect(w.state.session).toBe(sessionBefore);
  });

  it("R1.4: after register and sign-out, signing in succeeds and yields a session within 5 seconds", async () => {
    const w = makeWorld();
    const registered = await w.service.register(EMAIL, PASSWORD);
    await w.service.signOut();
    expect(w.state.session).toBeNull();

    const start = w.clock.ms;
    const result = await w.service.signIn(EMAIL, PASSWORD);

    expect(result.ok).toBe(true);
    if (!result.ok || !registered.ok) return;
    expect(result.value.userId).toBe(registered.value.userId);
    expect(w.state.session).toBe(registered.value.userId);
    expect(w.clock.ms - start).toBeLessThanOrEqual(5000);
  });

  it("R1.4: sign-in is case-insensitive on the email", async () => {
    const w = makeWorld();
    await w.service.register(EMAIL, PASSWORD);
    await w.service.signOut();

    const result = await w.service.signIn("STUDENT@example.com", PASSWORD);

    expect(result.ok).toBe(true);
    expect(w.state.session).not.toBeNull();
  });

  it("R1.5: wrong credentials give the generic message and leave the existing session unchanged", async () => {
    const w = makeWorld();
    await w.service.register(EMAIL, PASSWORD);
    const sessionBefore = w.state.session;

    const wrongPassword = await w.service.signIn(EMAIL, "not the password");
    const unknownEmail = await w.service.signIn("nobody@example.com", PASSWORD);

    for (const r of [wrongPassword, unknownEmail]) {
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.error.message).toBe(INVALID_CREDENTIALS_MESSAGE);
    }
    expect(w.state.session).toBe(sessionBefore);
  });

  it("R1.7: sign-out ends the session within 2 seconds", async () => {
    const w = makeWorld();
    await w.service.register(EMAIL, PASSWORD);
    expect(w.state.session).not.toBeNull();
    const start = w.clock.ms;

    const result = await w.service.signOut();

    expect(result.ok).toBe(true);
    expect(w.state.session).toBeNull();
    expect(await w.deps.auth.getCurrentUserId()).toBeNull();
    expect(w.clock.ms - start).toBeLessThanOrEqual(2000);
  });

  it("R1.7: the sign-out action ends the session and redirects to the sign-in form", async () => {
    const w = makeWorld();
    await w.service.register(EMAIL, PASSWORD);

    await expect(signOutAction()).rejects.toThrow("NEXT_REDIRECT:/sign-in");
    expect(w.state.session).toBeNull();
  });

  it("R1.4: the sign-in action redirects to the safe `next` target after success", async () => {
    const w = makeWorld();
    await w.service.register(EMAIL, PASSWORD);
    await w.service.signOut();

    const form = new FormData();
    form.set("email", EMAIL);
    form.set("password", PASSWORD);
    form.set("next", "/notes/abc?tab=1");

    await expect(signInAction({ status: "idle" } as never, form)).rejects.toThrow(
      "NEXT_REDIRECT:/notes/abc?tab=1"
    );
    expect(w.state.session).not.toBeNull();
  });

  it("R1.4: the sign-in action ignores an off-site `next` and goes to /", async () => {
    const w = makeWorld();
    await w.service.register(EMAIL, PASSWORD);
    await w.service.signOut();

    for (const hostile of ["//evil.example/x", "https://evil.example", "/\\evil.example"]) {
      const form = new FormData();
      form.set("email", EMAIL);
      form.set("password", PASSWORD);
      form.set("next", hostile);
      await expect(signInAction({ status: "idle" } as never, form)).rejects.toThrow(
        "NEXT_REDIRECT:/"
      );
    }
  });
});

// ---------------------------------------------------------------------------
// Protected-route redirect (R1.8)
// ---------------------------------------------------------------------------
describe("protected-route redirect through the real middleware", () => {
  it("R1.8: an unauthenticated request to a protected page is redirected to /sign-in with a safe `next`", async () => {
    makeWorld();

    const out = await visit("/notes/abc?tab=1");

    expect(out.status).toBe(307);
    expect(out.location!.pathname).toBe("/sign-in");
    const next = out.location!.searchParams.get("next");
    expect(next).toBe("/notes/abc?tab=1");
    expect(safeNextPath(next)).toBe(next);
  });

  it("R1.8: the root path redirects to a plain /sign-in", async () => {
    makeWorld();

    const out = await visit("/");

    expect(out.status).toBe(307);
    expect(out.location!.pathname).toBe("/sign-in");
    expect(out.location!.search).toBe("");
  });

  it("R1.8: unauthenticated API calls get 401 instead of a redirect", async () => {
    makeWorld();

    const out = await visit("/api/pages/x/attachments");

    expect(out.status).toBe(401);
    expect(out.location).toBeNull();
  });

  it("R1.8: auth pages stay reachable without a session", async () => {
    makeWorld();
    for (const path of ["/sign-in", "/register", "/forgot-password", "/reset-password"]) {
      const out = await visit(path);
      expect(out.passedThrough, path).toBe(true);
    }
  });

  it("R1.8: treats a failing session check as unauthenticated", async () => {
    makeWorld();
    hooks.getUserThrows = true;

    const out = await visit("/notes");

    expect(out.status).toBe(307);
    expect(out.location!.pathname).toBe("/sign-in");
  });

  it("R1.8: an attacker-shaped path cannot turn into an off-site `next`", () => {
    for (const pathname of ["//evil.example/x", "/\\evil.example"]) {
      const d = decideAuthAccess({ pathname, isAuthenticated: false });
      if (d.type !== "redirect") continue;
      const next = new URL(d.to, "http://localhost").searchParams.get("next");
      expect(safeNextPath(next)).toBe("/");
    }
  });

  it("full lifecycle: redirect, register, reach the page, sign out, redirected again", async () => {
    const w = makeWorld();

    expect((await visit("/planner")).status).toBe(307);

    await w.service.register(EMAIL, PASSWORD);
    const signedIn = await visit("/planner");
    expect(signedIn.passedThrough).toBe(true);
    expect(signedIn.status).toBe(200);

    // A signed-in student is sent away from the guest-only forms.
    const guestForm = await visit("/sign-in");
    expect(guestForm.status).toBe(307);
    expect(guestForm.location!.pathname).toBe("/");

    await w.service.signOut();
    const after = await visit("/planner");
    expect(after.status).toBe(307);
    expect(after.location!.pathname).toBe("/sign-in");
    expect(after.location!.searchParams.get("next")).toBe("/planner");
  });
});

// ---------------------------------------------------------------------------
// Password-reset email issuance (R21.1, R21.2)
// ---------------------------------------------------------------------------
describe("password-reset email issuance", () => {
  it("R21.2: a registered address gets exactly one reset email pointing at the reset page", async () => {
    const w = makeWorld();
    await w.service.register(EMAIL, PASSWORD);
    await w.service.signOut();

    const result = await w.service.requestPasswordReset(EMAIL);

    expect(result.ok).toBe(true);
    expect(w.emails).toHaveLength(1);
    expect(w.emails[0].to).toBe(EMAIL);
    expect(w.emails[0].redirectTo).toBe("http://localhost:3000/reset-password");
  });

  it("R21.2: the address is normalized before the email is issued", async () => {
    const w = makeWorld();
    await w.service.register(EMAIL, PASSWORD);

    await w.service.requestPasswordReset("  Student@EXAMPLE.com ");

    expect(w.emails.map((e) => e.to)).toEqual([EMAIL]);
  });

  it("R21.1: an unregistered address gets the same neutral reply and no email is issued", async () => {
    const w = makeWorld();
    await w.service.register(EMAIL, PASSWORD);

    const known = await w.service.requestPasswordReset(EMAIL);
    const unknown = await w.service.requestPasswordReset("nobody@example.com");

    expect(known).toEqual(unknown);
    expect(unknown.ok && unknown.value).toBe(RESET_REQUESTED_MESSAGE);
    expect(w.emails).toHaveLength(1);
    expect(w.emails.every((e) => e.to === EMAIL)).toBe(true);
  });

  it("R21.1: the neutral reply does not mention whether the account exists", async () => {
    const w = makeWorld();
    const result = await w.service.requestPasswordReset("nobody@example.com");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatch(/if an account exists/i);
    expect(result.value).not.toMatch(/not (found|registered)|no account|unknown/i);
  });

  it("R21.1: a syntactically invalid address is rejected and no email is issued", async () => {
    const w = makeWorld();
    await w.service.register(EMAIL, PASSWORD);

    const result = await w.service.requestPasswordReset("not-an-email");

    expect(result.ok).toBe(false);
    expect(w.emails).toHaveLength(0);
  });

  it("R21.2/21.3: the issued reset code sets a new password once, then is spent", async () => {
    const w = makeWorld();
    await w.service.register(EMAIL, PASSWORD);
    await w.service.signOut();
    await w.service.requestPasswordReset(EMAIL);
    const { code } = w.emails[0];

    const reset = await w.service.resetPassword(code, "a brand new password");
    expect(reset.ok).toBe(true);
    expect(w.state.session).toBeNull(); // recovery session is ended

    const old = await w.service.signIn(EMAIL, PASSWORD);
    expect(old.ok).toBe(false);
    const fresh = await w.service.signIn(EMAIL, "a brand new password");
    expect(fresh.ok).toBe(true);

    await w.service.signOut();
    const reuse = await w.service.resetPassword(code, "yet another password");
    expect(reuse.ok).toBe(false);
    expect((await w.service.signIn(EMAIL, "a brand new password")).ok).toBe(true);
  });
});
