import { describe, it, expect } from "vitest";
import {
  createMemoryStorage,
  createOutbox,
  withFallback,
  type OutboxEntry,
  type OutboxStorage,
} from "./outbox";
import {
  createPageSync,
  MESSAGES,
  type SaveTransportResult,
  type SyncState,
  type SyncTransport,
} from "./page-sync";
import { MAX_RETRY_ATTEMPTS } from "./retry";

const USER = "user-1";
const PAGE = "page-1";

function setup(
  script: SaveTransportResult[] = [],
  options: { remote?: { doc: unknown; version: number }; copyFails?: boolean } = {}
) {
  let content: unknown = { text: "v1" };
  const saves: { content: unknown; expectedVersion: number }[] = [];
  const copies: unknown[] = [];
  const states: SyncState[] = [];
  const outbox = createOutbox(createMemoryStorage());
  let recovered = 0;

  const transport: SyncTransport = {
    async save(c, expectedVersion) {
      saves.push({ content: c, expectedVersion });
      return script.shift() ?? { kind: "saved", version: expectedVersion + 1 };
    },
    async load() {
      return options.remote
        ? { ok: true, doc: options.remote.doc, version: options.remote.version }
        : { ok: false, message: "no remote" };
    },
    async createCopy(c) {
      copies.push(c);
      return options.copyFails
        ? { ok: false, message: "copy failed" }
        : { ok: true, title: "Page (conflict copy)" };
    },
  };

  const sync = createPageSync({
    userId: USER,
    pageId: PAGE,
    initialVersion: 1,
    getContent: () => content,
    transport,
    outbox,
    now: () => new Date("2027-01-01T00:00:00Z"),
    onState: (s) => states.push(s),
    onRecovered: () => recovered++,
  });

  return {
    sync,
    saves,
    copies,
    states,
    outbox,
    setContent: (c: unknown) => (content = c),
    recovered: () => recovered,
    lastState: () => states[states.length - 1],
  };
}

const offline: SaveTransportResult = { kind: "offline" };

describe("saving (R9.1)", () => {
  it("sends the content with the version it was based on and advances the version", async () => {
    const t = setup();
    expect(await t.sync.save()).toBe("saved");
    expect(t.saves).toEqual([{ content: { text: "v1" }, expectedVersion: 1 }]);
    expect(t.sync.getVersion()).toBe(2);

    t.setContent({ text: "v2" });
    await t.sync.save();
    expect(t.saves[1]).toEqual({ content: { text: "v2" }, expectedVersion: 2 });
  });

  it("clears the local copy once the server has the content", async () => {
    const t = setup();
    await t.sync.save();
    expect(await t.outbox.get(USER, PAGE)).toBeUndefined();
    expect(t.lastState()).toEqual({ phase: "idle" });
  });

  it("writes the content to the outbox before sending it", async () => {
    let seenDuringSave: OutboxEntry | undefined;
    const probeOutbox = createOutbox(createMemoryStorage());
    const sync = createPageSync({
      userId: USER,
      pageId: PAGE,
      initialVersion: 1,
      getContent: () => ({ text: "typed" }),
      transport: {
        async save() {
          seenDuringSave = await probeOutbox.get(USER, PAGE);
          return { kind: "saved", version: 2 };
        },
        load: async () => ({ ok: false, message: "" }),
        createCopy: async () => ({ ok: false, message: "" }),
      },
      outbox: probeOutbox,
    });
    await sync.save();
    expect(seenDuringSave).toMatchObject({
      userId: USER,
      pageId: PAGE,
      content: { text: "typed" },
      baseVersion: 1,
      status: "pending",
    });
  });
});

describe("offline retention and retry (R9.2, R9.4, R9.5)", () => {
  it("keeps the content locally and says it will sync on reconnect", async () => {
    const t = setup([offline]);
    t.setContent({ text: "unsaved" });
    expect(await t.sync.save()).toBe("halt");
    expect(t.lastState()).toEqual({ phase: "offline", message: MESSAGES.offline });
    expect(await t.outbox.get(USER, PAGE)).toMatchObject({
      content: { text: "unsaved" },
      status: "pending",
    });
  });

  it("treats a transport that throws like a lost connection", async () => {
    const t = setup();
    const sync = createPageSync({
      userId: USER,
      pageId: PAGE,
      initialVersion: 1,
      getContent: () => ({ text: "x" }),
      transport: {
        save: async () => {
          throw new Error("network");
        },
        load: async () => ({ ok: false, message: "" }),
        createCopy: async () => ({ ok: false, message: "" }),
      },
      outbox: t.outbox,
    });
    expect(await sync.save()).toBe("halt");
    expect(sync.getState().phase).toBe("offline");
  });

  it("retries on reconnect and recovers, clearing the local copy", async () => {
    const t = setup([offline]);
    await t.sync.save();
    expect(await t.sync.retryOnReconnect()).toBe("saved");
    expect(t.saves).toHaveLength(2);
    expect(t.lastState()).toEqual({ phase: "idle" });
    expect(await t.outbox.get(USER, PAGE)).toBeUndefined();
    expect(t.recovered()).toBe(1);
    // Nothing pending any more, so a second "online" event does nothing.
    expect(await t.sync.retryOnReconnect()).toBe("skipped");
    expect(t.saves).toHaveLength(2);
  });

  it("retries at most 5 times, then reports that synchronization has not completed", async () => {
    const t = setup(Array.from({ length: 20 }, () => offline));
    await t.sync.save(); // the original attempt
    const results: string[] = [];
    for (let i = 0; i < 8; i++) results.push(await t.sync.retryOnReconnect());

    expect(results.slice(0, MAX_RETRY_ATTEMPTS)).toEqual(Array(5).fill("halt"));
    expect(results.slice(MAX_RETRY_ATTEMPTS)).toEqual(["skipped", "skipped", "skipped"]);
    expect(t.saves).toHaveLength(1 + MAX_RETRY_ATTEMPTS);
    expect(t.lastState()).toEqual({ phase: "exhausted", message: MESSAGES.exhausted });
    // The content is still retained.
    expect(await t.outbox.get(USER, PAGE)).toMatchObject({
      content: { text: "v1" },
      status: "exhausted",
    });
  });

  it("stops retrying as soon as one retry succeeds", async () => {
    const t = setup([offline, offline, offline]);
    await t.sync.save();
    await t.sync.retryOnReconnect(); // fails
    await t.sync.retryOnReconnect(); // fails
    expect(await t.sync.retryOnReconnect()).toBe("saved"); // script exhausted -> saved
    expect(await t.sync.retryOnReconnect()).toBe("skipped");
    expect(t.saves).toHaveLength(4);
  });

  it("gives a new edit a fresh retry budget after retries were used up", async () => {
    const t = setup(Array.from({ length: 30 }, () => offline));
    await t.sync.save();
    for (let i = 0; i < 6; i++) await t.sync.retryOnReconnect();
    expect(t.sync.getState().phase).toBe("exhausted");

    t.setContent({ text: "newer" });
    await t.sync.save(); // a normal save after a new edit
    expect(t.sync.getState().phase).toBe("offline");
    expect(await t.sync.retryOnReconnect()).toBe("halt");
  });

  it("does nothing on reconnect when nothing is waiting", async () => {
    const t = setup();
    expect(await t.sync.retryOnReconnect()).toBe("skipped");
    expect(t.saves).toEqual([]);
  });

  it("reports a reachable-but-failing server as an error to retry later", async () => {
    const t = setup([{ kind: "unavailable", message: "x" }]);
    expect(await t.sync.save()).toBe("failed");
    expect(t.lastState()).toEqual({ phase: "error", message: MESSAGES.unavailable });
    expect(await t.outbox.get(USER, PAGE)).toBeDefined();
  });

  it("halts on a rejection, keeps the content, and shows the server's message", async () => {
    const t = setup([{ kind: "rejected", message: "Too long." }]);
    expect(await t.sync.save()).toBe("halt");
    expect(t.lastState()).toEqual({ phase: "error", message: "Too long." });
    expect(await t.outbox.get(USER, PAGE)).toMatchObject({ status: "rejected" });
  });

  it("never runs two saves at once", async () => {
    const t = setup();
    const [a, b] = await Promise.all([t.sync.save(), t.sync.save()]);
    expect([a, b].sort()).toEqual(["failed", "saved"]);
    expect(t.saves).toHaveLength(1);
  });
});

describe("conflicts (R9.7)", () => {
  const conflict: SaveTransportResult = { kind: "conflict" };

  it("flags the conflict and keeps the local version", async () => {
    const t = setup([conflict]);
    t.setContent({ text: "mine" });
    expect(await t.sync.save()).toBe("halt");
    expect(t.lastState()).toMatchObject({
      phase: "conflict",
      message: MESSAGES.conflict,
      conflict: { local: { text: "mine" } },
    });
    expect(await t.outbox.get(USER, PAGE)).toMatchObject({
      status: "conflict",
      content: { text: "mine" },
    });
  });

  it("keep-both saves the local version as a copy and adopts the remote one", async () => {
    const t = setup([conflict], { remote: { doc: { text: "theirs" }, version: 5 } });
    t.setContent({ text: "mine" });
    await t.sync.save();

    const result = await t.sync.resolveConflict("keep-both");
    expect(result).toMatchObject({ ok: true, replaceContent: { text: "theirs" } });
    expect(t.copies).toEqual([{ text: "mine" }]);
    expect(t.sync.getVersion()).toBe(5);
    expect(t.sync.getState()).toEqual({ phase: "idle" });
    expect(await t.outbox.get(USER, PAGE)).toBeUndefined();
  });

  it("keep-both discards nothing if the copy cannot be saved", async () => {
    const t = setup([conflict], {
      remote: { doc: { text: "theirs" }, version: 5 },
      copyFails: true,
    });
    t.setContent({ text: "mine" });
    await t.sync.save();

    expect(await t.sync.resolveConflict("keep-both")).toEqual({ ok: false, message: "copy failed" });
    expect(t.sync.getState().phase).toBe("conflict");
    expect(await t.outbox.get(USER, PAGE)).toMatchObject({ content: { text: "mine" } });
  });

  it("keep-theirs adopts the remote content only when chosen", async () => {
    const t = setup([conflict], { remote: { doc: { text: "theirs" }, version: 7 } });
    await t.sync.save();
    const result = await t.sync.resolveConflict("keep-theirs");
    expect(result).toMatchObject({ ok: true, replaceContent: { text: "theirs" } });
    expect(t.sync.getVersion()).toBe(7);
    expect(t.saves).toHaveLength(1);
  });

  it("keep-mine writes against the version just read, never blindly", async () => {
    const t = setup([conflict], { remote: { doc: { text: "theirs" }, version: 5 } });
    t.setContent({ text: "mine" });
    await t.sync.save();

    expect(await t.sync.resolveConflict("keep-mine")).toEqual({ ok: true });
    expect(t.saves[1]).toEqual({ content: { text: "mine" }, expectedVersion: 5 });
    expect(t.sync.getVersion()).toBe(6);
    expect(t.sync.getState()).toEqual({ phase: "idle" });
  });

  it("keep-mine reports another change that arrived while choosing", async () => {
    const t = setup([conflict, conflict], { remote: { doc: { text: "theirs" }, version: 5 } });
    await t.sync.save();
    const result = await t.sync.resolveConflict("keep-mine");
    expect(result).toMatchObject({ ok: false });
    expect(t.sync.getState().phase).toBe("conflict");
  });

  it("cannot resolve when there is no conflict", async () => {
    const t = setup();
    expect(await t.sync.resolveConflict("keep-both")).toMatchObject({ ok: false });
  });

  it("adoptVersion moves to a refreshed server version and clears waiting state", async () => {
    const t = setup([offline]);
    await t.sync.save();
    t.sync.adoptVersion(9);
    expect(t.sync.getVersion()).toBe(9);
    expect(t.sync.getState()).toEqual({ phase: "idle" });
    expect(await t.sync.retryOnReconnect()).toBe("skipped");
  });
});

describe("outbox", () => {
  const entry = (overrides: Partial<OutboxEntry> = {}): OutboxEntry => ({
    userId: USER,
    pageId: PAGE,
    content: { text: "x" },
    baseVersion: 1,
    status: "pending",
    queuedAt: "2027-01-01T00:00:00Z",
    retriesUsed: 0,
    ...overrides,
  });

  it("keeps one entry per user and page, replacing older content", async () => {
    const outbox = createOutbox(createMemoryStorage());
    await outbox.put(entry({ content: { text: "old" } }));
    await outbox.put(entry({ content: { text: "new" } }));
    expect((await outbox.get(USER, PAGE))?.content).toEqual({ text: "new" });
    await outbox.remove(USER, PAGE);
    expect(await outbox.get(USER, PAGE)).toBeUndefined();
  });

  it("never hands one student's retained content to another", async () => {
    const outbox = createOutbox(createMemoryStorage());
    await outbox.put(entry({ userId: "alice" }));
    expect(await outbox.get("bob", PAGE)).toBeUndefined();
    expect(await outbox.get("alice", PAGE)).toBeDefined();
  });

  it("stores copies, so later changes to the original do not leak in", async () => {
    const outbox = createOutbox(createMemoryStorage());
    const e = entry({ content: { text: "a" } });
    await outbox.put(e);
    (e.content as { text: string }).text = "mutated";
    expect((await outbox.get(USER, PAGE))?.content).toEqual({ text: "a" });
  });

  it("falls back to memory when the primary store fails, without losing content", async () => {
    const broken: OutboxStorage = {
      get: async () => {
        throw new Error("idb");
      },
      put: async () => {
        throw new Error("idb");
      },
      remove: async () => {
        throw new Error("idb");
      },
    };
    const outbox = createOutbox(withFallback(broken, createMemoryStorage()));
    await outbox.put(entry({ content: { text: "kept" } }));
    expect((await outbox.get(USER, PAGE))?.content).toEqual({ text: "kept" });
    await outbox.remove(USER, PAGE);
    expect(await outbox.get(USER, PAGE)).toBeUndefined();
  });

  it("does not block saving when the outbox itself is broken", async () => {
    const broken: OutboxStorage = {
      get: async () => {
        throw new Error("x");
      },
      put: async () => {
        throw new Error("x");
      },
      remove: async () => {
        throw new Error("x");
      },
    };
    const sync = createPageSync({
      userId: USER,
      pageId: PAGE,
      initialVersion: 1,
      getContent: () => ({ text: "x" }),
      transport: {
        save: async () => ({ kind: "saved", version: 2 }),
        load: async () => ({ ok: false, message: "" }),
        createCopy: async () => ({ ok: false, message: "" }),
      },
      outbox: createOutbox(broken),
    });
    expect(await sync.save()).toBe("saved");
  });
});
