/**
 * Integration tests for page persistence and synchronization (task 7.6;
 * Requirements 3.2, 3.3, 9.1, 9.3, 9.6, with 9.7 where a conflict arises).
 *
 * ┌──────────────────────────────────────────────────────────────────────────┐
 * │ These tests run against an IN-MEMORY FAKE of the Supabase transport, not │
 * │ a live Supabase project.                                                  │
 * └──────────────────────────────────────────────────────────────────────────┘
 *
 * What is real: the autosaver (autosave.ts), the page-sync client
 * (page-sync.ts), the retry state machine (retry.ts), the outbox (outbox.ts),
 * conflict resolution (conflict.ts) and the Realtime hook (use-page-realtime.ts,
 * with `react` reduced to a synchronous useEffect/useRef and
 * `@/lib/supabase/client` replaced by the fake client below).
 *
 * What is fake: `FakeServer` holds page rows with versions and applies saves
 * with the same optimistic-concurrency rule as the real `save_page_content`
 * path (a write applies only if `expectedVersion` equals the stored version).
 * It also plays the part of Supabase Realtime: it delivers `postgres_changes`
 * UPDATE payloads to subscribers with a configurable latency. Two `Device`s
 * share one server but have separate editors, outboxes and autosavers, like
 * two browsers signed in as the same student. `Device.refreshIfNewer` mirrors
 * PageEditor's function of the same name (it is a closure inside a React
 * component, so it cannot be imported); keep the two in step.
 *
 * All timing uses `vi.useFakeTimers()`. Fake request latency is 150 ms and
 * fake Realtime latency defaults to 400 ms.
 *
 * Assertions that still need a live project (not covered here):
 *  - real network and Postgres latency for persistence (R9.1), cross-device
 *    load (R9.3, "within 10 s of sign-in") and Realtime delivery (R9.6,
 *    "within 5 s"); these tests only show that the application's own timers and
 *    code paths add no more than the budgets, given the fake latencies;
 *  - that Supabase actually delivers UPDATE events for `public.pages` to the
 *    subscriber (the static check below only verifies the migration adds the
 *    table to the `supabase_realtime` publication);
 *  - that Row Level Security hides other students' page events from a
 *    subscriber and that the `version` column is present in the payload;
 *  - session establishment on the second device (sign-in) and the real
 *    `save_page_content` function, server actions and cookies.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAutosaver, type Autosaver, type AutosaveStatus } from "./autosave";
import { createMemoryStorage, createOutbox } from "./outbox";
import {
  createPageSync,
  MESSAGES,
  type PageSync,
  type SaveTransportResult,
  type SyncState,
  type SyncTransport,
} from "./page-sync";
import { MAX_RETRY_ATTEMPTS } from "./retry";
import { usePageRealtime } from "./use-page-realtime";

// ---------------------------------------------------------------------------
// Module mocks: run the real Realtime hook without a React renderer.
// ---------------------------------------------------------------------------

const hoisted = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
  activeClient: null as unknown,
}));

vi.mock("react", () => ({
  useEffect: (effect: () => void | (() => void)) => {
    hoisted.effects.push(effect);
  },
  useRef: (initial: unknown) => ({ current: initial }),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    if (!hoisted.activeClient) throw new Error("Supabase is not configured");
    return hoisted.activeClient;
  },
}));

// ---------------------------------------------------------------------------
// In-memory fake server (database + Realtime)
// ---------------------------------------------------------------------------

const USER = "student-1";
const PAGE = "page-1";
const OTHER_PAGE = "page-2";
/** Fake network latency of every request, in ms. */
const REQUEST_MS = 150;

interface Row {
  doc: unknown;
  version: number;
  /** Fake-clock time at which the latest version was persisted. */
  persistedAt: number;
}

interface RealtimePayload {
  new: Record<string, unknown>;
}

interface Subscription {
  event: string;
  filter: string;
  callback: (payload: RealtimePayload) => void;
  active: boolean;
}

class FakeServer {
  rows = new Map<string, Row>();
  copies: Array<{ pageId: string; content: unknown }> = [];
  subscriptions: Subscription[] = [];
  channelNames: string[] = [];
  removedChannels = 0;
  /** Delay before a Realtime event reaches a subscriber. */
  realtimeLatencyMs = 400;
  /** When false, Realtime events are dropped (a sleeping tab, a broken socket). */
  realtimeConnected = true;
  /** The next N saves fail with "server could not save right now". */
  failSaves = 0;

  seed(pageId: string, doc: unknown, version = 1): void {
    this.rows.set(pageId, { doc: structuredClone(doc), version, persistedAt: Date.now() });
  }

  row(pageId: string): Row {
    const row = this.rows.get(pageId);
    if (!row) throw new Error(`no row for ${pageId}`);
    return row;
  }

  /** `UPDATE pages SET ... WHERE id = $1 AND version = $expected`. */
  applySave(pageId: string, content: unknown, expectedVersion: number): SaveTransportResult {
    if (this.failSaves > 0) {
      this.failSaves -= 1;
      return { kind: "unavailable", message: "server busy" };
    }
    const row = this.row(pageId);
    if (row.version !== expectedVersion) return { kind: "conflict" };
    const next: Row = {
      doc: structuredClone(content),
      version: row.version + 1,
      persistedAt: Date.now(),
    };
    this.rows.set(pageId, next);
    this.broadcast(pageId, { id: pageId, version: next.version, content: next.doc });
    return { kind: "saved", version: next.version };
  }

  /** Deliver an UPDATE payload to subscribers of this page after the Realtime latency. */
  broadcast(pageId: string, newRow: Record<string, unknown>): void {
    if (!this.realtimeConnected) return;
    for (const sub of this.subscriptions) {
      if (sub.event !== "UPDATE" || sub.filter !== `id=eq.${pageId}`) continue;
      setTimeout(() => {
        if (sub.active) sub.callback({ new: structuredClone(newRow) });
      }, this.realtimeLatencyMs);
    }
  }

  activeSubscriptions(): number {
    return this.subscriptions.filter((s) => s.active).length;
  }

  /** The client object the Realtime hook receives from `createClient()`. */
  createClient() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const server = this;
    return {
      channel(name: string) {
        server.channelNames.push(name);
        const channel: {
          sub?: Subscription;
          pending?: Omit<Subscription, "active">;
          on: (
            type: string,
            filter: { event: string; filter: string },
            callback: (payload: RealtimePayload) => void
          ) => typeof channel;
          subscribe: () => typeof channel;
        } = {
          on(type, filter, callback) {
            if (type !== "postgres_changes") throw new Error(`unexpected channel type ${type}`);
            channel.pending = { event: filter.event, filter: filter.filter, callback };
            return channel;
          },
          subscribe() {
            if (!channel.pending) throw new Error("subscribe() before on()");
            channel.sub = { ...channel.pending, active: true };
            server.subscriptions.push(channel.sub);
            return channel;
          },
        };
        return channel;
      },
      removeChannel(channel: { sub?: Subscription }) {
        if (channel.sub) channel.sub.active = false;
        server.removedChannels += 1;
        return Promise.resolve("ok");
      },
    };
  }
}

// ---------------------------------------------------------------------------
// A device: editor content + real autosaver, page-sync client and outbox
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Device {
  name: string;
  pageId: string;
  transport: SyncTransport;
  sync: PageSync;
  saver: Autosaver;
  outbox: ReturnType<typeof createOutbox>;
  /** What the editor currently shows. */
  content: () => unknown;
  /** Times (fake clock) at which the editor was replaced by content from another device. */
  refreshedAt: number[];
  notices: string[];
  states: SyncState[];
  statuses: AutosaveStatus[];
  loadCount: () => number;
  online: boolean;
  /** The student types. */
  type: (doc: unknown) => void;
  /** PageEditor.refreshIfNewer, mirrored. */
  refreshIfNewer: (knownRemoteVersion?: number) => Promise<void>;
  /** Mount usePageRealtime for this device (what PageEditor does). */
  mountRealtime: () => () => void;
  /** Connectivity returns: the "online" window event handler of PageEditor. */
  goOnline: () => Promise<unknown>;
  goOffline: () => void;
  /** The tab regains visibility. */
  becomeVisible: () => Promise<void>;
  /** The page is closed. */
  close: () => void;
  realtimeHandlerCalls: number[];
}

/**
 * Open the page on a device. Like the page's server-rendered props, the editor
 * starts with the server's content and version at this moment.
 */
function openDevice(server: FakeServer, name: string, pageId = PAGE): Device {
  const initial = server.row(pageId);
  let content: unknown = structuredClone(initial.doc);
  let status: AutosaveStatus = "saved";
  let loads = 0;
  let closed = false;
  const cleanups: Array<() => void> = [];

  const device = { online: true } as Device;
  const states: SyncState[] = [];
  const statuses: AutosaveStatus[] = [];
  const refreshedAt: number[] = [];
  const notices: string[] = [];
  const realtimeHandlerCalls: number[] = [];

  const transport: SyncTransport = {
    async save(c, expectedVersion) {
      if (!device.online) return { kind: "offline" };
      await sleep(REQUEST_MS);
      return server.applySave(pageId, c, expectedVersion);
    },
    async load() {
      if (!device.online) return { ok: false, message: "Couldn't reach the server." };
      loads += 1;
      await sleep(REQUEST_MS);
      const row = server.row(pageId);
      return { ok: true, doc: structuredClone(row.doc), version: row.version };
    },
    async createCopy(c) {
      if (!device.online) return { ok: false, message: "Couldn't reach the server." };
      await sleep(REQUEST_MS);
      server.copies.push({ pageId, content: structuredClone(c) });
      return { ok: true, title: "Page (conflict copy)" };
    },
  };

  const outbox = createOutbox(createMemoryStorage());
  let saver!: Autosaver;
  const sync = createPageSync({
    userId: USER,
    pageId,
    initialVersion: initial.version,
    getContent: () => structuredClone(content),
    transport,
    outbox,
    onState: (s) => states.push(s),
    onRecovered: () => saver.acknowledgeSaved(),
  });
  saver = createAutosaver({
    save: () => sync.save(),
    onStatusChange: (s) => {
      status = s;
      statuses.push(s);
    },
  });

  async function refreshIfNewer(knownRemoteVersion?: number): Promise<void> {
    if (closed) return;
    if (knownRemoteVersion !== undefined && knownRemoteVersion <= sync.getVersion()) return;
    // Unsaved local edits are never overwritten.
    if (status !== "saved") return;
    const remote = await transport.load();
    if (!remote.ok) return;
    if (remote.version <= sync.getVersion()) return;
    // The student may have started typing while the request ran.
    if (status !== "saved") return;
    content = structuredClone(remote.doc);
    sync.adoptVersion(remote.version);
    refreshedAt.push(Date.now());
    notices.push("This page was updated from another device.");
  }

  Object.assign(device, {
    name,
    pageId,
    transport,
    sync,
    saver,
    outbox,
    content: () => content,
    refreshedAt,
    notices,
    states,
    statuses,
    loadCount: () => loads,
    realtimeHandlerCalls,
    type(doc: unknown) {
      content = structuredClone(doc);
      saver.notifyEdit();
    },
    refreshIfNewer,
    mountRealtime() {
      hoisted.effects = [];
      hoisted.activeClient = server.createClient();
      usePageRealtime(pageId, (version) => {
        realtimeHandlerCalls.push(version);
        void refreshIfNewer(version);
      });
      const cleanup = hoisted.effects
        .splice(0)
        .map((effect) => effect())
        .filter((c): c is () => void => typeof c === "function");
      const unmount = () => cleanup.forEach((c) => c());
      cleanups.push(unmount);
      return unmount;
    },
    goOnline() {
      device.online = true;
      return sync.retryOnReconnect();
    },
    goOffline() {
      device.online = false;
    },
    async becomeVisible() {
      await refreshIfNewer();
    },
    close() {
      closed = true;
      saver.dispose();
      cleanups.forEach((c) => c());
    },
  } satisfies Omit<Device, "online">);

  return device;
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

const richDoc = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Cell biology" }] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Mitochondria", marks: [{ type: "bold" }] },
        { type: "text", text: " make ATP." },
      ],
    },
  ],
};

let server: FakeServer;

beforeEach(() => {
  vi.useFakeTimers();
  hoisted.effects = [];
  hoisted.activeClient = null;
  server = new FakeServer();
  server.seed(PAGE, { text: "old" }, 1);
  server.seed(OTHER_PAGE, { text: "other" }, 1);
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// (a) Persistence within 3 s (R3.2, R9.1, R3.3)
// ---------------------------------------------------------------------------

describe("(a) persistence within 3 s of the last edit (R3.2, R9.1)", () => {
  it("does not touch the server before 3 s, then persists the content and bumps the version", async () => {
    const a = openDevice(server, "A");
    const editedAt = Date.now();
    a.type({ text: "new" });

    await advance(2999);
    expect(server.row(PAGE)).toMatchObject({ doc: { text: "old" }, version: 1 });

    await advance(1 + REQUEST_MS);
    const row = server.row(PAGE);
    expect(row.doc).toEqual({ text: "new" });
    expect(row.version).toBe(2);
    expect(a.sync.getVersion()).toBe(2);
    expect(a.saver.getStatus()).toBe("saved");

    // The application adds exactly the 3 s debounce to the request time.
    // R9.1 says "within 3 seconds of the change": see the report on whether a
    // debounce of exactly 3 s plus request time can meet it.
    expect(row.persistedAt - editedAt).toBe(3000 + REQUEST_MS);
  });

  it("persists only the final content of a burst of edits, as a single version step", async () => {
    const a = openDevice(server, "A");
    for (const text of ["h", "he", "hel", "hell", "hello"]) {
      a.type({ text });
      await advance(500);
    }
    await advance(5000);
    expect(server.row(PAGE)).toMatchObject({ doc: { text: "hello" }, version: 2 });
  });

  it("persists structured formatting unchanged", async () => {
    const a = openDevice(server, "A");
    a.type(richDoc);
    await advance(3000 + REQUEST_MS);
    expect(server.row(PAGE).doc).toEqual(richDoc);
  });

  it("clears the local copy once the server has the content", async () => {
    const a = openDevice(server, "A");
    a.type({ text: "new" });
    await advance(3000 + REQUEST_MS);
    expect(await a.outbox.get(USER, PAGE)).toBeUndefined();
  });

  it("keeps the content in the outbox during the request, before the server has answered", async () => {
    const a = openDevice(server, "A");
    a.type({ text: "in flight" });
    await advance(3000 + REQUEST_MS - 1);
    expect(server.row(PAGE).version).toBe(1);
    expect(await a.outbox.get(USER, PAGE)).toMatchObject({
      content: { text: "in flight" },
      baseVersion: 1,
      status: "pending",
    });
  });

  it("when the server cannot save, keeps the content locally and persists it on the 10 s retry (R3.3)", async () => {
    server.failSaves = 1;
    const a = openDevice(server, "A");
    a.type({ text: "retry me" });

    await advance(3000 + REQUEST_MS);
    expect(server.row(PAGE)).toMatchObject({ doc: { text: "old" }, version: 1 });
    expect(a.saver.getStatus()).toBe("failed");
    expect(a.states.at(-1)).toEqual({ phase: "error", message: MESSAGES.unavailable });
    expect(await a.outbox.get(USER, PAGE)).toMatchObject({ content: { text: "retry me" } });
    expect(a.content()).toEqual({ text: "retry me" });

    // Retry timer: 10 s after the failure became known (3000 + 150).
    await advance(10_000 - 1);
    expect(server.row(PAGE).version).toBe(1);
    await advance(1 + REQUEST_MS);
    expect(server.row(PAGE)).toMatchObject({ doc: { text: "retry me" }, version: 2 });
    expect(a.saver.getStatus()).toBe("saved");
    expect(await a.outbox.get(USER, PAGE)).toBeUndefined();
  });

  it("when the server cannot save, the next edit retries at once with the newest content", async () => {
    server.failSaves = 1;
    const a = openDevice(server, "A");
    a.type({ text: "first" });
    await advance(3000 + REQUEST_MS);
    a.type({ text: "second" });
    await advance(REQUEST_MS);
    expect(server.row(PAGE)).toMatchObject({ doc: { text: "second" }, version: 2 });
    await advance(60_000);
    expect(server.row(PAGE).version).toBe(2); // the old retry timer did not save again
  });

  it("when offline, holds the content until connectivity returns and then persists it (R9.4)", async () => {
    const a = openDevice(server, "A");
    a.goOffline();
    a.type({ text: "written offline" });
    await advance(3000);
    expect(a.states.at(-1)).toEqual({ phase: "offline", message: MESSAGES.offline });
    expect(await a.outbox.get(USER, PAGE)).toMatchObject({ content: { text: "written offline" } });
    await advance(60_000);
    expect(server.row(PAGE).version).toBe(1);

    const retry = a.goOnline();
    await advance(REQUEST_MS);
    expect(await retry).toBe("saved");
    expect(server.row(PAGE)).toMatchObject({ doc: { text: "written offline" }, version: 2 });
    expect(a.saver.getStatus()).toBe("saved");
    expect(await a.outbox.get(USER, PAGE)).toBeUndefined();
  });

  it("gives up after 5 failed reconnect retries, keeps the content and says sync has not completed (R9.5)", async () => {
    const a = openDevice(server, "A");
    a.goOffline();
    a.type({ text: "stuck" });
    await advance(3000);

    // "online" events arrive but the server stays unreachable.
    for (let i = 0; i < MAX_RETRY_ATTEMPTS; i += 1) {
      expect(await a.sync.retryOnReconnect()).toBe("halt");
    }
    expect(a.states.at(-1)).toEqual({ phase: "exhausted", message: MESSAGES.exhausted });
    expect(await a.sync.retryOnReconnect()).toBe("skipped");
    expect(await a.outbox.get(USER, PAGE)).toMatchObject({
      content: { text: "stuck" },
      status: "exhausted",
    });
    expect(server.row(PAGE).version).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// (b) Cross-device availability (R9.3)
// ---------------------------------------------------------------------------

describe("(b) most recently persisted content on a second device (R9.3)", () => {
  it("a second device signing in loads the content the first device persisted, well inside 10 s", async () => {
    const a = openDevice(server, "A");
    a.type(richDoc);
    await advance(3000 + REQUEST_MS);

    const signedInAt = Date.now();
    const b = openDevice(server, "B");
    const loading = b.transport.load();
    await advance(REQUEST_MS);
    const loaded = await loading;

    expect(loaded).toEqual({ ok: true, doc: richDoc, version: 2 });
    expect(Date.now() - signedInAt).toBeLessThanOrEqual(10_000);
    expect(b.content()).toEqual(richDoc);
    expect(b.sync.getVersion()).toBe(2);
  });

  it("provides only persisted content: a draft still inside the 3 s window is not visible", async () => {
    const a = openDevice(server, "A");
    a.type({ text: "draft" });
    await advance(1000);

    const b = openDevice(server, "B");
    expect(b.content()).toEqual({ text: "old" });

    await advance(2000 + REQUEST_MS);
    const c = openDevice(server, "C");
    expect(c.content()).toEqual({ text: "draft" });
  });

  it("provides the latest of several saves, with the matching version", async () => {
    const a = openDevice(server, "A");
    for (const text of ["one", "two", "three"]) {
      a.type({ text });
      await advance(3000 + REQUEST_MS);
    }
    const b = openDevice(server, "B");
    expect(b.content()).toEqual({ text: "three" });
    expect(b.sync.getVersion()).toBe(4);
  });

  it("does not expose content that is waiting offline on the first device", async () => {
    const a = openDevice(server, "A");
    a.goOffline();
    a.type({ text: "only on A" });
    await advance(30_000);

    const b = openDevice(server, "B");
    expect(b.content()).toEqual({ text: "old" });

    const retry = a.goOnline();
    await advance(REQUEST_MS);
    await retry;
    expect(openDevice(server, "B2").content()).toEqual({ text: "only on A" });
  });

  it("the second device can continue editing from the loaded version", async () => {
    const a = openDevice(server, "A");
    a.type({ text: "from A" });
    await advance(3000 + REQUEST_MS);

    const b = openDevice(server, "B");
    b.type({ text: "from A, then B" });
    await advance(3000 + REQUEST_MS);
    expect(server.row(PAGE)).toMatchObject({ doc: { text: "from A, then B" }, version: 3 });
  });
});

// ---------------------------------------------------------------------------
// (c) Realtime propagation within 5 s (R9.6)
// ---------------------------------------------------------------------------

describe("(c) Realtime propagation (R9.6)", () => {
  it("subscribes to UPDATE events of this page only", () => {
    const b = openDevice(server, "B");
    b.mountRealtime();
    expect(server.channelNames).toEqual([`page:${PAGE}`]);
    expect(server.subscriptions).toHaveLength(1);
    expect(server.subscriptions[0]).toMatchObject({
      event: "UPDATE",
      filter: `id=eq.${PAGE}`,
      active: true,
    });
  });

  it.each([1, 400, 4000])(
    "shows another device's saved content in the open editor within 5 s (Realtime latency %i ms)",
    async (latency) => {
      server.realtimeLatencyMs = latency;
      const a = openDevice(server, "A");
      const b = openDevice(server, "B");
      b.mountRealtime();

      a.type(richDoc);
      await advance(3000 + REQUEST_MS);
      const persistedAt = server.row(PAGE).persistedAt;
      await advance(latency + REQUEST_MS + 100);

      expect(b.content()).toEqual(richDoc);
      expect(b.sync.getVersion()).toBe(2);
      expect(b.notices).toEqual(["This page was updated from another device."]);
      expect(b.refreshedAt).toHaveLength(1);
      expect(b.refreshedAt[0]! - persistedAt).toBe(latency + REQUEST_MS);
      expect(b.refreshedAt[0]! - persistedAt).toBeLessThanOrEqual(5000);
      // Nothing was left unsaved or queued on B by the refresh.
      expect(b.saver.getStatus()).toBe("saved");
      expect(await b.outbox.get(USER, PAGE)).toBeUndefined();
    }
  );

  it("passes the new version from the payload to the handler", async () => {
    const a = openDevice(server, "A");
    const b = openDevice(server, "B");
    b.mountRealtime();
    a.type({ text: "x" });
    await advance(3000 + REQUEST_MS + 400);
    expect(b.realtimeHandlerCalls).toEqual([2]);
  });

  it("does not reload the page on the device that made the save (its own echo)", async () => {
    const a = openDevice(server, "A");
    a.mountRealtime();
    a.type({ text: "mine" });
    await advance(3000 + REQUEST_MS + 400 + 1000);

    expect(a.realtimeHandlerCalls).toEqual([2]); // the echo arrives...
    expect(a.loadCount()).toBe(0); // ...but version 2 is already known
    expect(a.refreshedAt).toHaveLength(0);
    expect(a.content()).toEqual({ text: "mine" });
  });

  it("ignores events for other pages", async () => {
    const b = openDevice(server, "B");
    b.mountRealtime();
    const c = openDevice(server, "C", OTHER_PAGE);
    c.mountRealtime(); // a subscriber of the other page does receive it
    c.type({ text: "other changed" });
    await advance(3000 + REQUEST_MS + 400 + 1000);
    expect(server.row(OTHER_PAGE).version).toBe(2);
    expect(c.realtimeHandlerCalls).toEqual([2]);
    expect(b.realtimeHandlerCalls).toEqual([]);
    expect(b.loadCount()).toBe(0);
  });

  it("does not overwrite unsaved local edits; saving them reports a conflict and keeps both versions (R9.7)", async () => {
    const a = openDevice(server, "A");
    const b = openDevice(server, "B");
    b.mountRealtime();

    a.type({ text: "A's version" }); // persisted at 3150, event at 3550
    await advance(2000);
    b.type({ text: "B's version" }); // B is dirty, would save at 5000
    await advance(1600); // t = 3600: event has arrived
    expect(b.realtimeHandlerCalls).toEqual([2]);
    expect(b.loadCount()).toBe(0);
    expect(b.content()).toEqual({ text: "B's version" });

    await advance(2000); // B's save at 5000 is answered at 5150
    expect(b.states.at(-1)).toMatchObject({ phase: "conflict", message: MESSAGES.conflict });
    expect(server.row(PAGE)).toMatchObject({ doc: { text: "A's version" }, version: 2 });
    expect(await b.outbox.get(USER, PAGE)).toMatchObject({
      content: { text: "B's version" },
      status: "conflict",
    });

    // Keep both: B's text becomes a separate page, B's editor adopts A's text.
    const choosing = b.sync.resolveConflict("keep-both");
    await advance(1000);
    const result = await choosing;
    expect(result).toMatchObject({ ok: true, replaceContent: { text: "A's version" } });
    expect(server.copies).toEqual([{ pageId: PAGE, content: { text: "B's version" } }]);
    expect(server.row(PAGE)).toMatchObject({ doc: { text: "A's version" }, version: 2 });
    expect(b.sync.getVersion()).toBe(2);
  });

  it("refreshes an idle editor, after which the student's next save builds on it without a conflict", async () => {
    const a = openDevice(server, "A");
    const b = openDevice(server, "B");
    b.mountRealtime();

    a.type({ text: "from A" });
    await advance(3000 + REQUEST_MS + 400 + REQUEST_MS); // event at 3550, reload done at 3700
    // B was idle ("saved") when it arrived, so it has refreshed already.
    expect(b.content()).toEqual({ text: "from A" });

    // Now B types and saves on top of version 2: no conflict.
    b.type({ text: "from A and B" });
    await advance(3000 + REQUEST_MS);
    expect(server.row(PAGE)).toMatchObject({ doc: { text: "from A and B" }, version: 3 });
  });

  it("converges when two devices take turns editing", async () => {
    const a = openDevice(server, "A");
    const b = openDevice(server, "B");
    a.mountRealtime();
    b.mountRealtime();

    for (const [device, text] of [
      [a, "a1"],
      [b, "b1"],
      [a, "a2"],
    ] as const) {
      device.type({ text });
      await advance(3000 + REQUEST_MS + 400 + REQUEST_MS + 100);
    }
    expect(server.row(PAGE)).toMatchObject({ doc: { text: "a2" }, version: 4 });
    expect(a.content()).toEqual({ text: "a2" });
    expect(b.content()).toEqual({ text: "a2" });
    expect(a.sync.getVersion()).toBe(4);
    expect(b.sync.getVersion()).toBe(4);
  });

  it("falls back to refreshing when the tab becomes visible if Realtime dropped the event", async () => {
    server.realtimeConnected = false;
    const a = openDevice(server, "A");
    const b = openDevice(server, "B");
    b.mountRealtime();
    a.type({ text: "missed by realtime" });
    await advance(60_000);
    expect(b.content()).toEqual({ text: "old" });

    const visible = b.becomeVisible();
    await advance(REQUEST_MS);
    await visible;
    expect(b.content()).toEqual({ text: "missed by realtime" });
    expect(b.sync.getVersion()).toBe(2);
  });

  it("keeps the old content when the refresh fails offline, and catches up once reconnected", async () => {
    const a = openDevice(server, "A");
    const b = openDevice(server, "B");
    b.mountRealtime();
    b.goOffline();
    a.type({ text: "while B was offline" });
    await advance(3000 + REQUEST_MS + 400 + 1000);

    expect(b.realtimeHandlerCalls).toEqual([2]);
    expect(b.content()).toEqual({ text: "old" });
    expect(b.sync.getVersion()).toBe(1);

    b.goOnline();
    const visible = b.becomeVisible();
    await advance(REQUEST_MS);
    await visible;
    expect(b.content()).toEqual({ text: "while B was offline" });
  });

  it("stops listening when the editor is closed", async () => {
    const a = openDevice(server, "A");
    const b = openDevice(server, "B");
    const unmount = b.mountRealtime();
    expect(server.activeSubscriptions()).toBe(1);

    unmount();
    expect(server.activeSubscriptions()).toBe(0);
    expect(server.removedChannels).toBe(1);

    a.type({ text: "after close" });
    await advance(60_000);
    expect(b.realtimeHandlerCalls).toEqual([]);
    expect(b.content()).toEqual({ text: "old" });
  });

  it("drops an event that is still in flight when the editor is closed", async () => {
    const a = openDevice(server, "A");
    const b = openDevice(server, "B");
    const unmount = b.mountRealtime();
    a.type({ text: "x" });
    await advance(3000 + REQUEST_MS + 50); // persisted; event due 350 ms later
    unmount();
    await advance(10_000);
    expect(b.realtimeHandlerCalls).toEqual([]);
  });

  it("treats the payload as a signal only: a missing version triggers no refresh", async () => {
    const b = openDevice(server, "B");
    b.mountRealtime();
    server.broadcast(PAGE, { id: PAGE, title: "renamed" }); // e.g. no usable version
    await advance(5000);
    expect(b.realtimeHandlerCalls).toEqual([]);
    expect(b.loadCount()).toBe(0);
  });

  it("accepts a numeric version delivered as a string", async () => {
    const b = openDevice(server, "B");
    b.mountRealtime();
    server.broadcast(PAGE, { id: PAGE, version: "2" });
    await advance(5000);
    expect(b.realtimeHandlerCalls).toEqual([2]);
  });

  it("does not fail the editor when Realtime cannot be set up", () => {
    const b = openDevice(server, "B");
    hoisted.effects = [];
    hoisted.activeClient = null; // createClient() throws
    usePageRealtime(PAGE, () => undefined);
    expect(() => hoisted.effects.splice(0).forEach((effect) => effect())).not.toThrow();
    expect(server.subscriptions).toHaveLength(0);
    expect(b.content()).toEqual({ text: "old" });
  });
});

// ---------------------------------------------------------------------------
// Static check that the database side of (c) is configured
// ---------------------------------------------------------------------------

describe("(c) Realtime publication (static check of the migration)", () => {
  it("adds public.pages to the supabase_realtime publication", () => {
    const sql = readFileSync(
      path.resolve(process.cwd(), "supabase/migrations/20261127000005_realtime.sql"),
      "utf8"
    );
    expect(sql).toMatch(/alter\s+publication\s+supabase_realtime\s+add\s+table\s+public\.pages/i);
  });
});
