import { describe, it, expect, vi } from "vitest";
import { createSearchService, type SearchStore } from "./service";
import type { SearchHit } from "./types";

const PAGE_ID = "00000000-0000-4000-8000-000000000001";
const TASK_ID = "00000000-0000-4000-8000-000000000002";
const EVENT_ID = "00000000-0000-4000-8000-000000000003";

function fakeStore(hits: SearchHit[] = []) {
  const search = vi.fn<SearchStore["search"]>(async () => ({ data: hits, error: null }));
  const store: SearchStore = { search };
  return { store, search };
}

describe("search query validation", () => {
  it("rejects an empty query without calling the store", async () => {
    const { store, search } = fakeStore();
    const result = await createSearchService(store).search("");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("validation");
      expect(result.error.field).toBe("query");
      expect(result.error.message).toMatch(/non-empty/i);
    }
    expect(search).not.toHaveBeenCalled();
  });

  it("rejects a whitespace-only query without calling the store", async () => {
    const { store, search } = fakeStore();
    const result = await createSearchService(store).search(" \t\n  ");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation");
    expect(search).not.toHaveBeenCalled();
  });

  it("accepts a 1-character query", async () => {
    const { store, search } = fakeStore();
    const result = await createSearchService(store).search("a");
    expect(result).toEqual({ ok: true, value: [] });
    expect(search).toHaveBeenCalledWith("a");
  });

  it("accepts a 200-character query", async () => {
    const { store, search } = fakeStore();
    const query = "a".repeat(200);
    const result = await createSearchService(store).search(query);
    expect(result.ok).toBe(true);
    expect(search).toHaveBeenCalledWith(query);
  });

  it("rejects a 201-character query and names the limit", async () => {
    const { store, search } = fakeStore();
    const result = await createSearchService(store).search("a".repeat(201));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("validation");
      expect(result.error.field).toBe("query");
      expect(result.error.message).toContain("200");
    }
    expect(search).not.toHaveBeenCalled();
  });

  it("measures the length after trimming", async () => {
    const { store, search } = fakeStore();
    const padded = `  ${"a".repeat(200)}  `;
    const result = await createSearchService(store).search(padded);
    expect(result.ok).toBe(true);
    expect(search).toHaveBeenCalledWith("a".repeat(200));
  });

  it("passes the trimmed query to the store", async () => {
    const { store, search } = fakeStore();
    await createSearchService(store).search("  Biology 101\t");
    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith("Biology 101");
  });
});

describe("search results", () => {
  it("returns type, title and a link for each result, in the store's order", async () => {
    const { store } = fakeStore([
      { type: "page", id: PAGE_ID, title: "Cell notes" },
      { type: "task", id: TASK_ID, title: "Read cell chapter" },
      { type: "event", id: EVENT_ID, title: "Cell quiz" },
    ]);
    const result = await createSearchService(store).search("cell");
    expect(result).toEqual({
      ok: true,
      value: [
        { type: "page", id: PAGE_ID, title: "Cell notes", href: `/notes/${PAGE_ID}` },
        { type: "task", id: TASK_ID, title: "Read cell chapter", href: "/tasks" },
        { type: "event", id: EVENT_ID, title: "Cell quiz", href: "/calendar" },
      ],
    });
  });

  it("returns an empty result for a valid query with no matches", async () => {
    const { store } = fakeStore([]);
    const result = await createSearchService(store).search("nothing here");
    expect(result).toEqual({ ok: true, value: [] });
  });
});

describe("search failures", () => {
  it("reports service_unavailable when the store returns an error", async () => {
    const store: SearchStore = {
      search: async () => ({ data: null, error: { code: "XX000", message: "boom" } }),
    };
    const result = await createSearchService(store).search("cell");
    expect(result).toEqual({
      ok: false,
      error: {
        code: "service_unavailable",
        message: "The search could not be completed. Please try again.",
        field: undefined,
      },
    });
  });

  it("reports service_unavailable when the store throws", async () => {
    const store: SearchStore = {
      search: async () => {
        throw new Error("network down");
      },
    };
    const result = await createSearchService(store).search("cell");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("service_unavailable");
  });

  it("reports service_unavailable when the store returns neither data nor an error", async () => {
    const store: SearchStore = { search: async () => ({ data: null, error: null }) };
    const result = await createSearchService(store).search("cell");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("service_unavailable");
  });
});
