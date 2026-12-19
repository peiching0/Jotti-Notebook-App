/**
 * Timing unit tests for the autosave debounce and the save-retry timer
 * (task 7.6; Requirements 3.2, 3.3, 9.1).
 *
 * Unlike autosave.test.ts, which injects a hand-rolled clock, these tests run
 * the production defaults (`realTimers`, 3 000 ms idle, 10 000 ms retry) under
 * `vi.useFakeTimers()` and wire the autosaver to the real page-sync client and
 * outbox, the same way PageEditor does. They therefore check what the student
 * actually experiences: when the request is sent, what is retained locally in
 * between, and that the 10 s timer is only used for failures that a timer can
 * fix.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTOSAVE_IDLE_MS,
  AUTOSAVE_MAX_WAIT_MS,
  AUTOSAVE_RETRY_MS,
  createAutosaver,
  type Autosaver,
  type AutosaveStatus,
} from "./autosave";
import { createMemoryStorage, createOutbox } from "./outbox";
import {
  createPageSync,
  MESSAGES,
  type SaveTransportResult,
  type SyncState,
  type SyncTransport,
} from "./page-sync";

const USER = "user-1";
const PAGE = "page-1";

interface SaveCall {
  /** Fake-clock time (ms since test start) at which the request was sent. */
  at: number;
  content: unknown;
  expectedVersion: number;
}

/**
 * The real autosaver + page-sync + outbox against a scripted transport.
 * `script` holds the results of successive saves; afterwards saves succeed.
 */
function setup(
  script: Array<SaveTransportResult | "throw"> = [],
  options: { requestMs?: number } = {}
) {
  const start = Date.now();
  const elapsed = () => Date.now() - start;
  let content: unknown = { text: "" };
  const calls: SaveCall[] = [];
  const statuses: AutosaveStatus[] = [];
  const states: SyncState[] = [];
  const outbox = createOutbox(createMemoryStorage());
  let saver!: Autosaver;

  const transport: SyncTransport = {
    async save(c, expectedVersion) {
      calls.push({ at: elapsed(), content: c, expectedVersion });
      if (options.requestMs) {
        await new Promise((resolve) => setTimeout(resolve, options.requestMs));
      }
      const next = script.shift();
      if (next === "throw") throw new Error("network down");
      return next ?? { kind: "saved", version: expectedVersion + 1 };
    },
    load: async () => ({ ok: false, message: "unused" }),
    createCopy: async () => ({ ok: false, message: "unused" }),
  };

  const sync = createPageSync({
    userId: USER,
    pageId: PAGE,
    initialVersion: 1,
    getContent: () => content,
    transport,
    outbox,
    onState: (s) => states.push(s),
    onRecovered: () => saver.acknowledgeSaved(),
  });

  // No `timers` option: this is the production timer wiring (setTimeout/Date.now).
  saver = createAutosaver({
    save: () => sync.save(),
    onStatusChange: (s) => statuses.push(s),
  });

  /** The student types: the editor content changes and the autosaver is told. */
  const type = (text: string) => {
    content = { text };
    saver.notifyEdit();
  };

  return {
    saver,
    sync,
    outbox,
    calls,
    statuses,
    states,
    elapsed,
    type,
    callTimes: () => calls.map((c) => c.at),
    lastState: () => states[states.length - 1],
  };
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("production timing constants", () => {
  it("uses 3 s idle, 10 s retry and a 10 s maximum wait", () => {
    expect(AUTOSAVE_IDLE_MS).toBe(3000);
    expect(AUTOSAVE_RETRY_MS).toBe(10000);
    expect(AUTOSAVE_MAX_WAIT_MS).toBe(10000);
  });
});

describe("3 s autosave debounce (R3.2)", () => {
  it("sends nothing before 3 s of inactivity and sends exactly at 3 s", async () => {
    const t = setup();
    t.type("hello");

    await advance(2999);
    expect(t.calls).toHaveLength(0);
    expect(t.saver.getStatus()).toBe("dirty");

    await advance(1);
    expect(t.callTimes()).toEqual([3000]);
    expect(t.saver.getStatus()).toBe("saved");
  });

  it("does not save when nothing was edited", async () => {
    const t = setup();
    await advance(120_000);
    expect(t.calls).toHaveLength(0);
    expect(t.saver.getStatus()).toBe("saved");
  });

  it("restarts the 3 s countdown on every edit and saves only the final content", async () => {
    const t = setup();
    t.type("a");
    await advance(2000);
    t.type("ab");
    await advance(2000);
    t.type("abc"); // last edit at t = 4000
    await advance(2999);
    expect(t.calls).toHaveLength(0);

    await advance(1);
    expect(t.calls).toEqual([{ at: 7000, content: { text: "abc" }, expectedVersion: 1 }]);
  });

  it("collapses a burst of edits into one request", async () => {
    const t = setup();
    for (let i = 0; i < 50; i += 1) t.type(`text ${i}`);
    await advance(30_000);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.content).toEqual({ text: "text 49" });
  });

  it("forces a save after 10 s of unbroken typing even though the 3 s idle never elapses", async () => {
    const t = setup();
    for (let i = 0; i < 10; i += 1) {
      t.type(`t${i}`); // edits at 0, 1 s, ... 9 s
      await advance(1000);
    }
    expect(t.callTimes()).toEqual([10_000]);
  });

  it("starts a second countdown for an edit made while the first save is in flight", async () => {
    const t = setup([], { requestMs: 1000 });
    t.type("first");
    await advance(3000); // request sent at 3000, answered at 4000
    expect(t.saver.getStatus()).toBe("saving");

    t.type("second"); // edit at t = 3000 + 0 while saving
    await advance(1000); // save completes at 4000
    expect(t.saver.getStatus()).toBe("dirty");

    await advance(2999);
    expect(t.calls).toHaveLength(1);
    await advance(1);
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1]).toMatchObject({ content: { text: "second" }, expectedVersion: 2 });
  });

  it("cancels the pending save when the autosaver is disposed (page closed)", async () => {
    const t = setup();
    t.type("unsaved");
    t.saver.dispose();
    await advance(60_000);
    expect(t.calls).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("10 s save-retry timer (R3.3, R9.1)", () => {
  const unavailable: SaveTransportResult = { kind: "unavailable", message: "server busy" };

  it("retries a failed save after exactly 10 s, not 9.999 s", async () => {
    const t = setup([unavailable]);
    t.type("draft");
    await advance(3000);
    expect(t.callTimes()).toEqual([3000]);
    expect(t.saver.getStatus()).toBe("failed");

    await advance(9999);
    expect(t.callTimes()).toEqual([3000]);
    await advance(1);
    expect(t.callTimes()).toEqual([3000, 13_000]);
    expect(t.saver.getStatus()).toBe("saved");
  });

  it("keeps the unsaved content and tells the student while waiting for the retry", async () => {
    const t = setup([unavailable]);
    t.type("precious");
    await advance(3000);
    await advance(5000); // part-way through the 10 s wait

    expect(t.lastState()).toEqual({ phase: "error", message: MESSAGES.unavailable });
    expect(t.saver.getStatus()).toBe("failed");
    expect(await t.outbox.get(USER, PAGE)).toMatchObject({
      content: { text: "precious" },
      baseVersion: 1,
      status: "pending",
    });
  });

  it("keeps retrying every 10 s until a save succeeds, then stops and clears the local copy", async () => {
    const t = setup([unavailable, unavailable, unavailable]);
    t.type("draft");
    await advance(3000 + 10_000 * 3);
    expect(t.callTimes()).toEqual([3000, 13_000, 23_000, 33_000]);
    expect(t.saver.getStatus()).toBe("saved");
    expect(t.lastState()).toEqual({ phase: "idle" });
    expect(await t.outbox.get(USER, PAGE)).toBeUndefined();

    await advance(120_000);
    expect(t.calls).toHaveLength(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retries with the latest content, based on the version the server still has", async () => {
    const t = setup([unavailable]);
    t.type("v1");
    await advance(3000);
    t.type("v2"); // an edit after a failure retries immediately
    await advance(0);
    expect(t.calls.map((c) => [c.at, c.content, c.expectedVersion])).toEqual([
      [3000, { text: "v1" }, 1],
      [3000, { text: "v2" }, 1],
    ]);
  });

  it("retries immediately on the next edit, which is earlier than the 10 s timer", async () => {
    const t = setup([unavailable]);
    t.type("draft");
    await advance(3000);
    await advance(4000); // t = 7000, retry timer would fire at 13 000

    t.type("draft!");
    await advance(0);
    expect(t.callTimes()).toEqual([3000, 7000]);
    expect(t.saver.getStatus()).toBe("saved");

    // The old 10 s timer was cancelled, so it must not fire a duplicate save.
    await advance(60_000);
    expect(t.calls).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retries on the timer when no edit happens in the 10 s", async () => {
    const t = setup([unavailable]);
    t.type("draft");
    await advance(3000);
    await advance(10_000);
    expect(t.callTimes()).toEqual([3000, 13_000]);
  });

  it("measures the 10 s from the moment the failure is known, not from the edit", async () => {
    const t = setup([unavailable], { requestMs: 1000 });
    t.type("draft");
    await advance(3000); // request sent at 3000
    await advance(1000); // failure known at 4000

    await advance(9999);
    expect(t.callTimes()).toEqual([3000]);
    await advance(1);
    expect(t.callTimes()).toEqual([3000, 14_000]);
  });

  it("does not run a second retry timer when failures follow each other", async () => {
    const t = setup([unavailable, unavailable]);
    t.type("draft");
    await advance(3000 + 10_000);
    expect(t.saver.getStatus()).toBe("failed");
    expect(vi.getTimerCount()).toBe(1); // exactly one pending retry
  });

  it("stops the pending retry when the autosaver is disposed", async () => {
    const t = setup([unavailable]);
    t.type("draft");
    await advance(3000);
    expect(vi.getTimerCount()).toBe(1);
    t.saver.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await advance(60_000);
    expect(t.calls).toHaveLength(1);
    // The content stays in the outbox for the next session (R9.2).
    expect(await t.outbox.get(USER, PAGE)).toMatchObject({ content: { text: "draft" } });
  });

  it("leaves no timer behind after a reconnect retry saves the content", async () => {
    const t = setup(["throw"]); // connectivity failure, then reconnect succeeds
    t.type("draft");
    await advance(3000);
    expect(t.saver.getStatus()).toBe("halted");
    await t.sync.retryOnReconnect();
    expect(t.saver.getStatus()).toBe("saved");
    await advance(60_000);
    expect(t.calls).toHaveLength(2);
  });
});

describe("failures the 10 s timer must not retry", () => {
  it("leaves a connectivity failure to the reconnect retry instead of the timer (R9.4)", async () => {
    const t = setup([{ kind: "offline" }]);
    t.type("draft");
    await advance(3000);
    expect(t.saver.getStatus()).toBe("halted");
    expect(t.lastState()).toEqual({ phase: "offline", message: MESSAGES.offline });

    await advance(120_000);
    expect(t.callTimes()).toEqual([3000]);
    expect(vi.getTimerCount()).toBe(0);
    // Content is still held locally for the reconnect retry.
    expect(await t.outbox.get(USER, PAGE)).toMatchObject({ content: { text: "draft" } });
  });

  it("treats a request that throws like a lost connection, with no timer retry", async () => {
    const t = setup(["throw"]);
    t.type("draft");
    await advance(3000);
    await advance(120_000);
    expect(t.callTimes()).toEqual([3000]);
    expect(t.lastState()?.phase).toBe("offline");
  });

  it("does not retry rejected content on a timer, but the next edit tries again", async () => {
    const t = setup([{ kind: "rejected", message: "Too long." }]);
    t.type("draft");
    await advance(3000);
    expect(t.saver.getStatus()).toBe("halted");
    expect(t.lastState()).toEqual({ phase: "error", message: "Too long." });

    await advance(120_000);
    expect(t.calls).toHaveLength(1);

    t.type("shorter");
    await advance(3000);
    expect(t.callTimes()).toEqual([3000, 126_000]);
    expect(t.saver.getStatus()).toBe("saved");
  });

  it("does not retry a conflict on a timer (both versions are kept, R9.7)", async () => {
    const t = setup([{ kind: "conflict" }]);
    t.type("mine");
    await advance(3000);
    expect(t.saver.getStatus()).toBe("halted");
    expect(t.lastState()?.phase).toBe("conflict");
    await advance(120_000);
    expect(t.calls).toHaveLength(1);
  });
});

describe("status reported to the editor while retrying", () => {
  it("goes dirty -> saving -> failed -> saving -> saved across one retry", async () => {
    const t = setup([{ kind: "unavailable", message: "x" }]);
    t.type("draft");
    await advance(3000 + 10_000);
    expect(t.statuses).toEqual(["dirty", "saving", "failed", "saving", "saved"]);
  });
});
