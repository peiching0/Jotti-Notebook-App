/**
 * Task 23.2: unit and property tests for the sidebar entries and route matching.
 * Requirements 22.1 (sidebar entries and order), 22.2 (active-entry highlighting).
 *
 * Pure logic only. Rendered markup is covered in src/components/shell/shell.test.tsx.
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { NAV_ITEMS, isNavActive, showsShell, type NavItem } from "@/lib/ui/nav";

const EXPECTED: ReadonlyArray<readonly [string, string]> = [
  ["Dashboard", "/"],
  ["My Notes", "/notes"],
  ["My Subjects", "/subjects"],
  ["AI Study Assistant", "/ai"],
  ["Study Planner", "/planner"],
  ["Tasks & Assignments", "/tasks"],
  ["Goals & Progress", "/goals"],
  ["Settings", "/settings"],
];

function activeLabels(pathname: string): string[] {
  return NAV_ITEMS.filter((item) => isNavActive(item, pathname)).map((item) => item.label);
}

describe("NAV_ITEMS (R22.1)", () => {
  it("has the eight sidebar entries in the required order with the right hrefs", () => {
    expect(NAV_ITEMS.map((i) => [i.label, i.href])).toEqual(EXPECTED.map((e) => [...e]));
  });

  it("has unique hrefs and labels", () => {
    expect(new Set(NAV_ITEMS.map((i) => i.href)).size).toBe(NAV_ITEMS.length);
    expect(new Set(NAV_ITEMS.map((i) => i.label)).size).toBe(NAV_ITEMS.length);
  });
});

describe("isNavActive (R22.2)", () => {
  it.each(EXPECTED)("%s is the only active entry on its own route %s", (label, href) => {
    expect(activeLabels(href)).toEqual([label]);
  });

  it.each(EXPECTED.filter(([, href]) => href !== "/"))(
    "%s stays active on sub-routes of %s",
    (label, href) => {
      expect(activeLabels(`${href}/abc-123`)).toEqual([label]);
      expect(activeLabels(`${href}/a/b`)).toEqual([label]);
    },
  );

  it.each([
    ["/search", "My Notes"],
    ["/tags", "My Notes"],
    ["/templates", "My Notes"],
    ["/shared", "My Notes"],
    ["/flashcards", "AI Study Assistant"],
    ["/flashcards/deck-1/study", "AI Study Assistant"],
    ["/calendar", "Study Planner"],
    ["/reminders", "Tasks & Assignments"],
    ["/notifications", "Settings"],
  ])("%s highlights %s via alsoActiveFor", (pathname, label) => {
    expect(activeLabels(pathname)).toEqual([label]);
  });

  it("only activates Dashboard on exactly '/'", () => {
    const dashboard = NAV_ITEMS[0];
    expect(isNavActive(dashboard, "/")).toBe(true);
    for (const p of ["/notes", "/notes/1", "/settings", "/anything", "//", "/ "]) {
      expect(isNavActive(dashboard, p)).toBe(false);
    }
  });

  it("does not match paths that merely share a string prefix", () => {
    expect(activeLabels("/notesx")).toEqual([]);
    expect(activeLabels("/api/notes")).toEqual([]);
    expect(activeLabels("/aix")).toEqual([]);
    expect(activeLabels("/settings-old")).toEqual([]);
  });

  it("activates nothing on an unknown route", () => {
    expect(activeLabels("/does-not-exist")).toEqual([]);
  });
});

describe("showsShell (R22.1)", () => {
  it.each(["/sign-in", "/register", "/forgot-password", "/reset-password", "/reset-password/x"])(
    "hides the sidebar on %s",
    (pathname) => {
      expect(showsShell(pathname)).toBe(false);
    },
  );

  it.each(["/", "/notes", "/notes/abc", "/ai", "/settings", "/flashcards/1"])(
    "shows the sidebar on %s",
    (pathname) => {
      expect(showsShell(pathname)).toBe(true);
    },
  );

  it("shows the sidebar on every nav entry route", () => {
    for (const item of NAV_ITEMS) expect(showsShell(item.href)).toBe(true);
  });
});

describe("property: exactly one nav entry is active for any path belonging to an entry", () => {
  const segment = fc.stringMatching(/^[a-z0-9][a-z0-9_-]{0,15}$/);
  const prefixes: Array<{ item: NavItem; prefix: string }> = NAV_ITEMS.flatMap((item) =>
    [item.href, ...(item.alsoActiveFor ?? [])].map((prefix) => ({ item, prefix })),
  );

  it("activates exactly the owning entry for a prefix plus any sub-path", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...prefixes),
        fc.array(segment, { maxLength: 4 }),
        ({ item, prefix }, segments) => {
          // The dashboard only owns "/" itself, so it has no sub-paths.
          const path = prefix === "/" ? "/" : [prefix, ...segments].join("/");
          const active = NAV_ITEMS.filter((i) => isNavActive(i, path));
          expect(active).toHaveLength(1);
          expect(active[0]).toBe(item);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("never activates more than one entry for any path at all", () => {
    fc.assert(
      fc.property(fc.array(segment, { maxLength: 4 }), (segments) => {
        const path = `/${segments.join("/")}`;
        expect(NAV_ITEMS.filter((i) => isNavActive(i, path)).length).toBeLessThanOrEqual(1);
      }),
      { numRuns: 200 },
    );
  });
});
