/**
 * Task 23.2: unit and "responsive snapshot" tests for the app shell, the shared
 * loading/error/empty states and the dashboard card layout.
 * Requirements 22.1, 22.2, 22.4, 22.5, 22.6, 22.7.
 *
 * LIMITATION: there is no browser or jsdom in this project, so components are
 * rendered to static markup with react-dom/server. The "snapshots" below assert
 * that the responsive Tailwind classes for each breakpoint (mobile, tablet,
 * desktop) are present in that markup. Real layout rendering (CSS cascade,
 * media queries, drawer open/close interaction, overflow) is NOT verified here.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as fc from "fast-check";

let mockPathname = "/";
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

// Client-only / server-action-backed children are not under test here.
vi.mock("@/components/dashboard/QuickCreateNote", () => ({
  QuickCreateNote: () => <button type="button">Create note</button>,
}));
vi.mock("@/components/reminders/LocalTime", () => ({
  LocalTime: ({ iso }: { iso: string }) => <time dateTime={iso}>{iso}</time>,
}));

import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, ErrorState, LoadingState } from "@/components/shell/StateViews";
import { DashboardError } from "@/components/dashboard/DashboardError";
import { DashboardSkeleton } from "@/components/dashboard/DashboardSkeleton";
import { DashboardView } from "@/components/dashboard/DashboardView";
import { NAV_ITEMS } from "@/lib/ui/nav";
import type { DashboardData } from "@/lib/dashboard/types";

function renderShell(pathname: string, child = "PAGE-CONTENT"): string {
  mockPathname = pathname;
  return renderToStaticMarkup(
    <AppShell>
      <main>{child}</main>
    </AppShell>,
  );
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;");
}

interface Anchor {
  href: string;
  text: string;
  ariaCurrent: string | null;
  className: string;
}

/** Anchors inside <nav aria-label="Main">, in document order. */
function navAnchors(html: string): Anchor[] {
  const nav = /<nav aria-label="Main">([\s\S]*?)<\/nav>/.exec(html);
  if (!nav) return [];
  const anchors: Anchor[] = [];
  for (const m of nav[1].matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)) {
    const attr = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(m[1])?.[1] ?? null;
    anchors.push({
      href: attr("href") ?? "",
      text: m[2],
      ariaCurrent: attr("aria-current"),
      className: attr("class") ?? "",
    });
  }
  return anchors;
}

function emptyDashboard(overrides: Partial<DashboardData> = {}): DashboardData {
  const zero = { completed: 0, total: 0 };
  return {
    displayName: "Sam",
    pageCount: 0,
    subjectCount: 0,
    upcoming: [],
    recentPages: [],
    progress: { tasks: zero, goals: zero, planItems: zero, overallPercent: null },
    dailyGoals: [],
    todayPlan: [],
    motivationalMessage: "Every note counts.",
    isEmpty: true,
    today: "2027-03-10",
    ...overrides,
  };
}

function populatedDashboard(): DashboardData {
  return emptyDashboard({
    isEmpty: false,
    pageCount: 3,
    subjectCount: 2,
    upcoming: [{ type: "task", id: "t1", title: "Essay", when: "2027-03-12", completed: false }],
    recentPages: [{ id: "p1", title: "Biology", lastEditedAt: "2027-03-10T10:00:00.000Z" }],
    progress: {
      tasks: { completed: 1, total: 2 },
      goals: { completed: 0, total: 1 },
      planItems: { completed: 0, total: 0 },
      overallPercent: 33,
    },
    dailyGoals: [{ id: "g1", title: "Read", progress: 40 }],
    todayPlan: [{ id: "i1", title: "Review", completed: false }],
  });
}

describe("AppShell sidebar entries (R22.1)", () => {
  it("renders the eight entries in the required order with the right hrefs", () => {
    const anchors = navAnchors(renderShell("/"));
    expect(anchors.map((a) => [a.text, a.href])).toEqual([
      ["Dashboard", "/"],
      ["My Notes", "/notes"],
      ["My Subjects", "/subjects"],
      ["AI Study Assistant", "/ai"],
      ["Study Planner", "/planner"],
      [escapeHtml("Tasks & Assignments"), "/tasks"],
      [escapeHtml("Goals & Progress"), "/goals"],
      ["Settings", "/settings"],
    ]);
  });

  it("renders the page content next to the sidebar", () => {
    expect(renderShell("/notes")).toContain("PAGE-CONTENT");
  });

  it.each(["/sign-in", "/register", "/forgot-password", "/reset-password"])(
    "does not render the shell on %s",
    (pathname) => {
      const html = renderShell(pathname);
      expect(html).toContain("PAGE-CONTENT");
      expect(html).not.toContain("app-sidebar");
      expect(html).not.toContain('aria-label="Main"');
      expect(html).not.toContain("Menu");
    },
  );
});

describe("AppShell active entry (R22.2)", () => {
  const cases: Array<[string, string]> = [
    ["/", "/"],
    ["/notes", "/notes"],
    ["/notes/abc-123", "/notes"],
    ["/search", "/notes"],
    ["/tags", "/notes"],
    ["/templates", "/notes"],
    ["/shared", "/notes"],
    ["/subjects", "/subjects"],
    ["/subjects/s1", "/subjects"],
    ["/ai", "/ai"],
    ["/flashcards", "/ai"],
    ["/flashcards/d1/study", "/ai"],
    ["/planner", "/planner"],
    ["/calendar", "/planner"],
    ["/tasks", "/tasks"],
    ["/tasks/t1", "/tasks"],
    ["/reminders", "/tasks"],
    ["/goals", "/goals"],
    ["/settings", "/settings"],
    ["/notifications", "/settings"],
  ];

  it.each(cases)("on %s only the %s entry has aria-current=page", (pathname, expectedHref) => {
    const anchors = navAnchors(renderShell(pathname));
    const current = anchors.filter((a) => a.ariaCurrent === "page");
    expect(current.map((a) => a.href)).toEqual([expectedHref]);
    // Inactive entries carry no aria-current attribute at all.
    expect(anchors.filter((a) => a.ariaCurrent !== null)).toHaveLength(1);
  });

  it("marks the active entry visually as well", () => {
    const anchors = navAnchors(renderShell("/goals"));
    const active = anchors.find((a) => a.href === "/goals")!;
    const inactive = anchors.find((a) => a.href === "/notes")!;
    expect(active.className).toContain("bg-sky-soft");
    expect(inactive.className).not.toContain("bg-sky-soft ");
    expect(inactive.className).toContain("hover:bg-sky-softer");
  });

  it("marks Dashboard active only on '/'", () => {
    expect(navAnchors(renderShell("/"))[0].ariaCurrent).toBe("page");
    expect(navAnchors(renderShell("/notes"))[0].ariaCurrent).toBeNull();
  });

  it("marks no entry active on an unknown signed-in route", () => {
    expect(navAnchors(renderShell("/nowhere")).filter((a) => a.ariaCurrent)).toHaveLength(0);
  });

  it("property: exactly one anchor has aria-current for any nav-owned path", () => {
    const owned = NAV_ITEMS.flatMap((i) => [i.href, ...(i.alsoActiveFor ?? [])]);
    fc.assert(
      fc.property(
        fc.constantFrom(...owned),
        fc.stringMatching(/^[a-z0-9]{1,10}$/),
        (prefix, seg) => {
          const path = prefix === "/" ? "/" : `${prefix}/${seg}`;
          const anchors = navAnchors(renderShell(path));
          expect(anchors).toHaveLength(NAV_ITEMS.length);
          expect(anchors.filter((a) => a.ariaCurrent === "page")).toHaveLength(1);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("Shared states (R22.5, R22.6, R22.7)", () => {
  it("loading state has role=status and a label", () => {
    const html = renderToStaticMarkup(<LoadingState />);
    expect(html).toContain('role="status"');
    expect(html).toContain("Loading…");
    expect(renderToStaticMarkup(<LoadingState label="Loading notes" />)).toContain("Loading notes…");
  });

  it("error state has role=alert and a default message", () => {
    const html = renderToStaticMarkup(<ErrorState />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Something went wrong. Please try again.");
  });

  it("error state shows a retry button only when onRetry is given", () => {
    expect(renderToStaticMarkup(<ErrorState message="Boom" />)).not.toContain("Try again");
    expect(renderToStaticMarkup(<ErrorState message="Boom" />)).not.toContain("<button");
    const withRetry = renderToStaticMarkup(<ErrorState message="Boom" onRetry={() => {}} />);
    expect(withRetry).toContain("Boom");
    expect(withRetry).toContain("<button");
    expect(withRetry).toContain("Try again");
  });

  it("error state renders extra children", () => {
    expect(renderToStaticMarkup(<ErrorState><a href="/x">Reload</a></ErrorState>)).toContain("Reload");
  });

  it("empty state shows title, hint and action", () => {
    const html = renderToStaticMarkup(
      <EmptyState title="No notes yet" hint="Create your first note" action={<a href="/notes">New note</a>} />,
    );
    expect(html).toContain("No notes yet");
    expect(html).toContain("Create your first note");
    expect(html).toContain("New note");
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('role="status"');
  });

  it("empty state omits the hint and action when not given", () => {
    const html = renderToStaticMarkup(<EmptyState title="Nothing here" />);
    expect(html).toContain("Nothing here");
    expect(html).not.toContain("text-sm");
    expect(html).not.toContain("<a");
  });

  it("states use the shared card styling", () => {
    for (const html of [
      renderToStaticMarkup(<LoadingState />),
      renderToStaticMarkup(<ErrorState />),
      renderToStaticMarkup(<EmptyState title="t" />),
    ]) {
      expect(html).toContain('class="card ');
    }
  });
});

describe("Dashboard states (R22.5, R22.6, R14.11)", () => {
  it("DashboardError shows the exact message, role=alert and never any data", () => {
    const html = renderToStaticMarkup(<DashboardError />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("The dashboard could not be loaded.");
    for (const forbidden of ["Welcome back", "Notes", "Subjects", "Study progress", "Upcoming deadlines"]) {
      expect(html).not.toContain(forbidden);
    }
  });

  it("DashboardError offers a Reload link without onRetry and a retry button with it", () => {
    const noRetry = renderToStaticMarkup(<DashboardError />);
    expect(noRetry).toContain("Reload");
    expect(noRetry).not.toContain("Try again");
    const withRetry = renderToStaticMarkup(<DashboardError onRetry={() => {}} />);
    expect(withRetry).toContain("Try again");
    expect(withRetry).not.toContain("Reload");
    expect(withRetry).toContain("The dashboard could not be loaded.");
  });

  it("DashboardSkeleton is a labelled status region with six card placeholders", () => {
    const html = renderToStaticMarkup(<DashboardSkeleton />);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-label="Loading dashboard"');
    expect(html).toContain("animate-pulse");
    // One wide header card plus six cards.
    expect(html.match(/class="card /g)).toHaveLength(7);
  });
});

describe("Dashboard card states (R22.4, R22.7)", () => {
  it("shows per-card empty messages for a student with no data", () => {
    const html = renderToStaticMarkup(<DashboardView data={emptyDashboard()} />);
    expect(html).toContain("Welcome back, Sam");
    expect(html).toContain("Start your notebook");
    expect(html).toContain("Nothing to track yet");
    expect(html).toContain("No upcoming deadlines");
    expect(html).toContain("No notes yet");
    expect(html).toContain("No goals for today");
  });

  it("shows data cards and no empty messages for a populated dashboard", () => {
    const html = renderToStaticMarkup(<DashboardView data={populatedDashboard()} />);
    expect(html).toContain("Essay");
    expect(html).toContain("Biology");
    expect(html).toContain("Read");
    expect(html).toContain("Overall: 33% complete");
    expect(html).not.toContain("Start your notebook");
    expect(html).not.toContain("Nothing to track yet");
    expect(html).not.toContain("No upcoming deadlines");
    expect(html).not.toContain("No goals for today");
  });
});

describe("Responsive snapshots (R22.4): class presence only, layout not verified", () => {
  describe("mobile (< md): top bar with a drawer toggle", () => {
    it("renders a top bar that is hidden from the md breakpoint up", () => {
      const html = renderShell("/");
      const header = /<header class="([^"]*)"/.exec(html)?.[1] ?? "";
      expect(header.split(" ")).toContain("md:hidden");
      expect(header).toContain("flex");
    });

    it("renders a closed menu button wired to the sidebar", () => {
      const html = renderShell("/");
      expect(html).toContain('aria-expanded="false"');
      expect(html).toContain('aria-controls="app-sidebar"');
      expect(html).toContain(">Menu<");
    });

    it("hides the sidebar by default below md", () => {
      const aside = /<aside id="app-sidebar" class="([^"]*)"/.exec(renderShell("/"))?.[1] ?? "";
      expect(aside.split(" ")[0]).toBe("hidden");
    });
  });

  describe("tablet / desktop (>= md): persistent sidebar", () => {
    it("lays out the shell as a flex row from md", () => {
      const html = renderShell("/");
      expect(html).toMatch(/<div class="min-h-screen md:flex">/);
    });

    it("shows the sidebar as a fixed-width sticky column from md", () => {
      const aside = /<aside id="app-sidebar" class="([^"]*)"/.exec(renderShell("/"))?.[1] ?? "";
      const classes = aside.split(" ");
      for (const c of ["md:block", "md:sticky", "md:top-0", "md:h-screen", "md:w-60", "md:shrink-0", "md:overflow-y-auto"]) {
        expect(classes).toContain(c);
      }
    });

    it("shows the desktop brand link only from md", () => {
      expect(renderShell("/")).toMatch(/class="mb-4 hidden [^"]*md:block"/);
    });

    it("lets the content column shrink and fill the remaining width", () => {
      expect(renderShell("/")).toContain('<div class="min-w-0 flex-1">');
    });
  });

  describe("dashboard grid across breakpoints", () => {
    const grid = "sm:grid-cols-2 lg:grid-cols-3";

    it("is one column on mobile, two on tablet (sm), three on desktop (lg)", () => {
      const html = renderToStaticMarkup(<DashboardView data={populatedDashboard()} />);
      expect(html).toMatch(new RegExp(`<div class="mx-auto grid max-w-6xl gap-4 p-4 ${grid}">`));
    });

    it("lets the welcome card span the full grid at every breakpoint", () => {
      const html = renderToStaticMarkup(<DashboardView data={populatedDashboard()} />);
      expect(html).toContain("sm:col-span-2 lg:col-span-3");
    });

    it("lets the empty-state banner span the full grid", () => {
      const html = renderToStaticMarkup(<DashboardView data={emptyDashboard()} />);
      expect(html.match(/sm:col-span-2 lg:col-span-3/g)).toHaveLength(2);
    });

    it("keeps the loading skeleton on the same grid as the dashboard", () => {
      expect(renderToStaticMarkup(<DashboardSkeleton />)).toContain(grid);
    });

    it("centres the error card with a bounded width", () => {
      expect(renderToStaticMarkup(<DashboardError />)).toContain('class="mx-auto max-w-md p-4"');
    });
  });
});
