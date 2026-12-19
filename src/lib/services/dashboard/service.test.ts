import { describe, expect, it, vi } from "vitest";
import { err, ok, type Result } from "@/lib/core/result";
import type { DashboardData } from "@/lib/dashboard/types";
import type { OwnedRows } from "@/lib/dashboard/aggregate";
import {
  NOT_AUTHENTICATED,
  createDashboardService,
  nextUntitledTitle,
  type DashboardStore,
  type NotesPort,
  type StoreError,
} from "./service";

const NOW = new Date("2026-06-15T12:00:00.000Z");
const rows: OwnedRows = {
  profile: null,
  pages: [],
  subjects: [],
  tasks: [],
  events: [],
  goals: [],
  planItems: [],
};
const DATA = { displayName: "Ada", today: "2026-06-15" } as unknown as DashboardData;

function makeStore(result: () => ReturnType<DashboardStore["load"]>): DashboardStore {
  return { load: vi.fn(result) };
}

function build(store: DashboardStore, notes: NotesPort = makeNotes().port) {
  const assembleDashboard = vi.fn(() => DATA);
  const service = createDashboardService(store, { now: () => NOW, assembleDashboard, notes });
  return { service, assembleDashboard };
}

const clash = (): Result<{ id: string }> =>
  err(
    "validation",
    "A page with that name already exists here. Names must be unique within their parent.",
    "name"
  );

interface NotesOptions {
  section?: Result<{ sectionId: string } | null>;
  notebookId?: Result<string | null>;
  /** Titles that already exist in the target section. */
  taken?: string[];
}

function makeNotes(options: NotesOptions = {}) {
  const taken = new Set(options.taken ?? []);
  const calls: string[] = [];
  const port: NotesPort = {
    findDefaultSection: vi.fn(async () => options.section ?? ok(null)),
    findNotebookId: vi.fn(async () => options.notebookId ?? ok(null)),
    createNotebook: vi.fn(async (name: string) => {
      calls.push(`notebook:${name}`);
      return ok({ id: "nb-new" });
    }),
    createSection: vi.fn(async (notebookId: string, name: string) => {
      calls.push(`section:${notebookId}:${name}`);
      return ok({ id: "sec-new" });
    }),
    createPage: vi.fn(async (sectionId: string, title: string) => {
      calls.push(`page:${sectionId}:${title}`);
      if (taken.has(title)) return clash();
      return ok({ id: `page-${title}` });
    }),
  };
  return { port, calls };
}

describe("assemble", () => {
  it("returns the assembled dashboard with the injected clock", async () => {
    const store = makeStore(async () => ({ data: { userId: "u1", rows }, error: null }));
    const { service, assembleDashboard } = build(store);
    const result = await service.assemble();
    expect(result).toEqual({ ok: true, value: DATA });
    expect(assembleDashboard).toHaveBeenCalledWith({ userId: "u1", now: NOW, rows });
  });

  it("fails with service_unavailable and no data on a store error (R14.11)", async () => {
    const error: StoreError = { code: "XX000", message: "boom" };
    const { service, assembleDashboard } = build(makeStore(async () => ({ data: null, error })));
    const result = await service.assemble();
    expect(result).toEqual({
      ok: false,
      error: {
        code: "service_unavailable",
        message: "The dashboard could not be loaded. Please try again.",
        field: undefined,
      },
    });
    expect(assembleDashboard).not.toHaveBeenCalled();
  });

  it("fails with service_unavailable when the store throws", async () => {
    const { service, assembleDashboard } = build(
      makeStore(async () => {
        throw new Error("network down");
      })
    );
    const result = await service.assemble();
    expect(!result.ok && result.error.code).toBe("service_unavailable");
    expect(assembleDashboard).not.toHaveBeenCalled();
  });

  it("fails with service_unavailable when the store returns neither data nor error", async () => {
    const { service } = build(makeStore(async () => ({ data: null, error: null })));
    const result = await service.assemble();
    expect(!result.ok && result.error.code).toBe("service_unavailable");
  });

  it("returns not_authorized when nobody is signed in", async () => {
    const { service } = build(
      makeStore(async () => ({
        data: null,
        error: { code: NOT_AUTHENTICATED, message: "Not signed in" },
      }))
    );
    const result = await service.assemble();
    expect(result).toEqual({
      ok: false,
      error: {
        code: "not_authorized",
        message: "You need to sign in to see your dashboard.",
        field: undefined,
      },
    });
  });
});

describe("nextUntitledTitle", () => {
  it("numbers attempts after the first", () => {
    expect(nextUntitledTitle(1)).toBe("Untitled note");
    expect(nextUntitledTitle(2)).toBe("Untitled note (2)");
    expect(nextUntitledTitle(20)).toBe("Untitled note (20)");
  });
});

describe("quickCreateNote", () => {
  const store = makeStore(async () => ({ data: null, error: null }));

  it("creates the page in the most recent section", async () => {
    const { port, calls } = makeNotes({ section: ok({ sectionId: "sec-1" }) });
    const result = await build(store, port).service.quickCreateNote();
    expect(result).toEqual({ ok: true, value: { pageId: "page-Untitled note" } });
    expect(calls).toEqual(["page:sec-1:Untitled note"]);
  });

  it("creates My Notes and General when the student has no section", async () => {
    const { port, calls } = makeNotes();
    const result = await build(store, port).service.quickCreateNote();
    expect(result.ok).toBe(true);
    expect(calls).toEqual([
      "notebook:My Notes",
      "section:nb-new:General",
      "page:sec-new:Untitled note",
    ]);
  });

  it("reuses an existing My Notes notebook", async () => {
    const { port, calls } = makeNotes({ notebookId: ok("nb-existing") });
    const result = await build(store, port).service.quickCreateNote();
    expect(result.ok).toBe(true);
    expect(calls).toEqual(["section:nb-existing:General", "page:sec-new:Untitled note"]);
  });

  it("retries the title on unique clashes", async () => {
    const { port, calls } = makeNotes({
      section: ok({ sectionId: "sec-1" }),
      taken: ["Untitled note", "Untitled note (2)"],
    });
    const result = await build(store, port).service.quickCreateNote();
    expect(result).toEqual({ ok: true, value: { pageId: "page-Untitled note (3)" } });
    expect(calls).toEqual([
      "page:sec-1:Untitled note",
      "page:sec-1:Untitled note (2)",
      "page:sec-1:Untitled note (3)",
    ]);
  });

  it("gives up after 20 attempts with the clash error", async () => {
    const taken = Array.from({ length: 25 }, (_, i) => nextUntitledTitle(i + 1));
    const { port } = makeNotes({ section: ok({ sectionId: "sec-1" }), taken });
    const result = await build(store, port).service.quickCreateNote();
    expect(!result.ok && result.error.code).toBe("validation");
    expect(port.createPage).toHaveBeenCalledTimes(20);
  });

  it("does not retry on other errors", async () => {
    const { port } = makeNotes({ section: ok({ sectionId: "sec-1" }) });
    port.createPage = vi.fn(async () => err<{ id: string }>("not_authorized", "No access."));
    const result = await build(store, port).service.quickCreateNote();
    expect(!result.ok && result.error.code).toBe("not_authorized");
    expect(port.createPage).toHaveBeenCalledTimes(1);
  });

  it("surfaces failures finding the section or creating the notebook and section", async () => {
    const lookup = makeNotes({ section: err("service_unavailable", "down") });
    const r1 = await build(store, lookup.port).service.quickCreateNote();
    expect(!r1.ok && r1.error.message).toBe("down");
    expect(lookup.port.createPage).not.toHaveBeenCalled();

    const nb = makeNotes();
    nb.port.createNotebook = vi.fn(async () => err<{ id: string }>("validation", "bad name", "name"));
    const r2 = await build(store, nb.port).service.quickCreateNote();
    expect(!r2.ok && r2.error.message).toBe("bad name");

    const sec = makeNotes({ notebookId: ok("nb") });
    sec.port.createSection = vi.fn(async () => err<{ id: string }>("not_found", "no notebook"));
    const r3 = await build(store, sec.port).service.quickCreateNote();
    expect(!r3.ok && r3.error.code).toBe("not_found");
    expect(sec.port.createPage).not.toHaveBeenCalled();
  });

  it("returns service_unavailable when a port call throws", async () => {
    const { port } = makeNotes({ section: ok({ sectionId: "sec-1" }) });
    port.createPage = vi.fn(async () => {
      throw new Error("boom");
    });
    const result = await build(store, port).service.quickCreateNote();
    expect(!result.ok && result.error.code).toBe("service_unavailable");
  });

  it("rejects malformed ids when isUuid is supplied", async () => {
    const { port } = makeNotes({ section: ok({ sectionId: "not-a-uuid" }) });
    const service = createDashboardService(store, {
      now: () => NOW,
      assembleDashboard: () => DATA,
      notes: port,
      isUuid: () => false,
    });
    const result = await service.quickCreateNote();
    expect(!result.ok && result.error.code).toBe("service_unavailable");
    expect(port.createPage).not.toHaveBeenCalled();
  });
});
