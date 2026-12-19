import { describe, it, expect } from "vitest";
import { decideAuthAccess, safeNextPath } from "./routes";

describe("decideAuthAccess (R1.8)", () => {
  it("redirects unauthenticated visitors to sign-in, remembering the destination", () => {
    expect(
      decideAuthAccess({ pathname: "/notes", search: "?id=1", isAuthenticated: false })
    ).toEqual({ type: "redirect", to: "/sign-in?next=%2Fnotes%3Fid%3D1" });
    expect(decideAuthAccess({ pathname: "/", isAuthenticated: false })).toEqual({
      type: "redirect",
      to: "/sign-in",
    });
  });

  it("lets visitors reach the public auth pages", () => {
    for (const pathname of ["/sign-in", "/register", "/forgot-password", "/reset-password"]) {
      expect(decideAuthAccess({ pathname, isAuthenticated: false })).toEqual({
        type: "next",
      });
    }
  });

  it("lets the cron dispatch endpoint through without a session", () => {
    expect(
      decideAuthAccess({ pathname: "/api/reminders/dispatch", isAuthenticated: false })
    ).toEqual({ type: "next" });
    // Other API routes stay protected.
    expect(decideAuthAccess({ pathname: "/api/reminders", isAuthenticated: false })).toEqual({
      type: "unauthorized",
    });
  });

  it("answers API requests from visitors with 401 instead of a redirect", () => {
    expect(decideAuthAccess({ pathname: "/api/ai/summarize", isAuthenticated: false })).toEqual(
      { type: "unauthorized" }
    );
  });

  it("sends signed-in students away from sign-in and register", () => {
    expect(decideAuthAccess({ pathname: "/sign-in", isAuthenticated: true })).toEqual({
      type: "redirect",
      to: "/",
    });
    expect(decideAuthAccess({ pathname: "/notes", isAuthenticated: true })).toEqual({
      type: "next",
    });
  });

  it("does not treat lookalike paths as public", () => {
    expect(
      decideAuthAccess({ pathname: "/sign-in-evil", isAuthenticated: false }).type
    ).toBe("redirect");
  });
});

describe("safeNextPath", () => {
  it("keeps same-site relative paths", () => {
    expect(safeNextPath("/settings")).toBe("/settings");
    expect(safeNextPath("/notes?id=2#top")).toBe("/notes?id=2#top");
  });

  it("falls back for anything that could leave the site or loop", () => {
    for (const bad of [
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "javascript:alert(1)",
      "notes",
      "",
      "/sign-in",
      "/register?x=1",
      undefined,
      42,
    ]) {
      expect(safeNextPath(bad)).toBe("/");
    }
  });
});
