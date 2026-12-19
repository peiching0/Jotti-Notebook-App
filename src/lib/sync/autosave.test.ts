import { describe, it, expect } from "vitest";
import {
  AUTOSAVE_IDLE_MS,
  AUTOSAVE_MAX_WAIT_MS,
  AUTOSAVE_RETRY_MS,
  createAutosaver,
  type Autosaver,
  type AutosaveSaveResult,
  type AutosaveStatus,
  type TimerApi,
} from "./autosave";

/** Let pending promise continuations run. */
async function tick(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

interface FakeTimer {
  id: number;
  at: number;
  fn: () => void;
}

/** Manual clock implementing TimerApi. */
class FakeClock implements TimerApi {
  current = 0;
  timers: FakeTimer[] = [];
  private nextId = 1;

  set(callback: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.timers.push({ id, at: this.current + ms, fn: callback });
    return id;
  }

  clear(handle: unknown): void {
    this.timers = this.timers.filter((t) => t.id !== handle);
  }

  now(): number {
    return this.current;
  }

  /** Advance time, running due timers in time order and flushing promises after each. */
  async advance(ms: number): Promise<void> {
    const target = this.current + ms;
    for (;;) {
      const due = this.timers
        .filter((t) => t.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.timers = this.timers.filter((t) => t.id !== due.id);
      this.current = Math.max(this.current, due.at);
      due.fn();
      await tick();
    }
    this.current = target;
    await tick();
  }
}

type Outcome = AutosaveSaveResult | "throw";

interface Harness {
  clock: FakeClock;
  saver: Autosaver;
  statuses: AutosaveStatus[];
  /** Clock time of every save call. */
  calls: number[];
  maxActive: () => number;
  /** Settle the oldest pending save (manual mode only). */
  settle: (outcome: Outcome) => Promise<void>;
  pending: () => number;
}

/**
 * script: outcomes returned by successive saves (then "saved"), or "manual" to
 * leave every save pending until `settle` is called.
 */
function setup(script: Outcome[] | "manual" = []): Harness {
  const clock = new FakeClock();
  const statuses: AutosaveStatus[] = [];
  const calls: number[] = [];
  const queue: Array<(o: Outcome) => void> = [];
  let active = 0;
  let max = 0;

  const save = (): Promise<AutosaveSaveResult> => {
    calls.push(clock.now());
    active += 1;
    max = Math.max(max, active);
    return new Promise<AutosaveSaveResult>((resolve, reject) => {
      const settle = (o: Outcome): void => {
        active -= 1;
        if (o === "throw") reject(new Error("boom"));
        else resolve(o);
      };
      if (script === "manual") queue.push(settle);
      else settle(script.shift() ?? "saved");
    });
  };

  const saver = createAutosaver({
    save,
    onStatusChange: (s) => statuses.push(s),
    timers: clock,
  });

  return {
    clock,
    saver,
    statuses,
    calls,
    maxActive: () => max,
    settle: async (outcome) => {
      const next = queue.shift();
      if (!next) throw new Error("no pending save");
      next(outcome);
      await tick();
    },
    pending: () => queue.length,
  };
}

describe("autosave defaults", () => {
  it("exposes the required constants", () => {
    expect(AUTOSAVE_IDLE_MS).toBe(3000);
    expect(AUTOSAVE_RETRY_MS).toBe(10000);
    expect(AUTOSAVE_MAX_WAIT_MS).toBe(10000);
  });

  it("starts as saved", () => {
    const h = setup();
    expect(h.saver.getStatus()).toBe("saved");
  });
});

describe("idle debounce (Requirement 3.2)", () => {
  it("saves exactly 3000ms after the edit, not at 2999ms", async () => {
    const h = setup();
    h.saver.notifyEdit();
    await h.clock.advance(2999);
    expect(h.calls).toEqual([]);
    await h.clock.advance(1);
    expect(h.calls).toEqual([3000]);
  });

  it("each edit resets the debounce", async () => {
    const h = setup();
    h.saver.notifyEdit();
    await h.clock.advance(2000);
    h.saver.notifyEdit();
    await h.clock.advance(2999);
    expect(h.calls).toEqual([]);
    await h.clock.advance(1);
    expect(h.calls).toEqual([5000]);
  });

  it("a burst of edits yields one save", async () => {
    const h = setup();
    for (let i = 0; i < 20; i += 1) h.saver.notifyEdit();
    await h.clock.advance(10000);
    expect(h.calls).toEqual([3000]);
    expect(h.saver.getStatus()).toBe("saved");
  });

  it("maxWait forces a save after 10000ms of continuous typing", async () => {
    const h = setup();
    for (let i = 0; i < 10; i += 1) {
      h.saver.notifyEdit(); // edits at 0, 1000, ... 9000
      await h.clock.advance(1000);
      if (i < 9) expect(h.calls).toEqual([]);
    }
    expect(h.calls).toEqual([10000]);
  });

  it("honours custom idle/maxWait options", async () => {
    const clock = new FakeClock();
    const calls: number[] = [];
    const saver = createAutosaver({
      save: async () => {
        calls.push(clock.now());
        return "saved";
      },
      idleMs: 100,
      maxWaitMs: 250,
      timers: clock,
    });
    for (let i = 0; i < 5; i += 1) {
      saver.notifyEdit();
      await clock.advance(80);
    }
    expect(calls).toEqual([250]);
  });
});

describe("status transitions", () => {
  it("goes saved -> dirty -> saving -> saved", async () => {
    const h = setup();
    h.saver.notifyEdit();
    expect(h.saver.getStatus()).toBe("dirty");
    await h.clock.advance(3000);
    expect(h.statuses).toEqual(["dirty", "saving", "saved"]);
    expect(h.saver.getStatus()).toBe("saved");
  });

  it("onStatusChange fires only on actual changes", async () => {
    const h = setup();
    h.saver.notifyEdit();
    h.saver.notifyEdit();
    h.saver.notifyEdit();
    expect(h.statuses).toEqual(["dirty"]);
    h.saver.acknowledgeSaved(); // ignored while dirty
    expect(h.statuses).toEqual(["dirty"]);
    await h.clock.advance(3000);
    expect(h.statuses).toEqual(["dirty", "saving", "saved"]);
    h.saver.acknowledgeSaved(); // no-op when saved
    expect(h.statuses).toEqual(["dirty", "saving", "saved"]);
  });
});

describe("edits during a save", () => {
  it("triggers a second save after the first completes, never concurrently", async () => {
    const h = setup("manual");
    h.saver.notifyEdit();
    await h.clock.advance(3000);
    expect(h.saver.getStatus()).toBe("saving");
    expect(h.calls).toEqual([3000]);

    h.saver.notifyEdit(); // during the save
    await h.clock.advance(5000); // would have fired the idle timer
    expect(h.calls).toEqual([3000]);

    await h.settle("saved");
    expect(h.saver.getStatus()).toBe("dirty");
    await h.clock.advance(2999);
    expect(h.calls).toEqual([3000]);
    await h.clock.advance(1);
    expect(h.calls).toEqual([3000, 11000]);
    expect(h.saver.getStatus()).toBe("saving");

    await h.settle("saved");
    expect(h.saver.getStatus()).toBe("saved");
    expect(h.maxActive()).toBe(1);
  });

  it("retries immediately when a save fails after a newer edit", async () => {
    const h = setup("manual");
    h.saver.notifyEdit();
    await h.clock.advance(3000);
    h.saver.notifyEdit();
    await h.settle("failed");
    expect(h.calls).toEqual([3000, 3000]);
    expect(h.saver.getStatus()).toBe("saving");
    await h.settle("saved");
    expect(h.saver.getStatus()).toBe("saved");
    expect(h.clock.timers).toEqual([]);
    expect(h.maxActive()).toBe(1);
  });
});

describe("failure and retry (Requirements 3.3, 9.1)", () => {
  it("retries every 10000ms (not before) until the save succeeds", async () => {
    const h = setup(["failed", "failed", "saved"]);
    h.saver.notifyEdit();
    await h.clock.advance(3000);
    expect(h.calls).toEqual([3000]);
    expect(h.saver.getStatus()).toBe("failed");

    await h.clock.advance(9999);
    expect(h.calls).toEqual([3000]);
    await h.clock.advance(1);
    expect(h.calls).toEqual([3000, 13000]);
    expect(h.saver.getStatus()).toBe("failed");

    await h.clock.advance(9999);
    expect(h.calls).toEqual([3000, 13000]);
    await h.clock.advance(1);
    expect(h.calls).toEqual([3000, 13000, 23000]);
    expect(h.saver.getStatus()).toBe("saved");

    await h.clock.advance(60000);
    expect(h.calls).toHaveLength(3);
    expect(h.statuses).toEqual(["dirty", "saving", "failed", "saving", "failed", "saving", "saved"]);
  });

  it("a new edit after a failure retries immediately and cancels the retry timer", async () => {
    const h = setup(["failed", "saved"]);
    h.saver.notifyEdit();
    await h.clock.advance(3000);
    expect(h.saver.getStatus()).toBe("failed");
    await h.clock.advance(4000); // t = 7000, before the 13000 retry

    h.saver.notifyEdit();
    expect(h.calls).toEqual([3000, 7000]); // immediate, synchronous with the edit
    await tick();
    expect(h.saver.getStatus()).toBe("saved");
    expect(h.clock.timers).toEqual([]);

    await h.clock.advance(30000);
    expect(h.calls).toHaveLength(2); // no double save from the old timer
  });

  it("counts a thrown error as a failure", async () => {
    const h = setup(["throw", "saved"]);
    h.saver.notifyEdit();
    await h.clock.advance(3000);
    expect(h.saver.getStatus()).toBe("failed");
    await h.clock.advance(10000);
    expect(h.calls).toEqual([3000, 13000]);
    expect(h.saver.getStatus()).toBe("saved");
  });

  it("counts a synchronous throw from save as a failure", async () => {
    const clock = new FakeClock();
    let n = 0;
    const saver = createAutosaver({
      save: () => {
        n += 1;
        throw new Error("sync");
      },
      timers: clock,
    });
    saver.notifyEdit();
    await clock.advance(3000);
    expect(saver.getStatus()).toBe("failed");
    await clock.advance(10000);
    expect(n).toBe(2);
  });
});

describe("halt result", () => {
  it("stops auto-retries until the next edit", async () => {
    const h = setup(["halt", "saved"]);
    h.saver.notifyEdit();
    await h.clock.advance(3000);
    expect(h.saver.getStatus()).toBe("halted");
    expect(h.clock.timers).toEqual([]);

    await h.clock.advance(120000);
    expect(h.calls).toEqual([3000]);

    h.saver.notifyEdit();
    expect(h.saver.getStatus()).toBe("dirty");
    await h.clock.advance(2999);
    expect(h.calls).toEqual([3000]);
    await h.clock.advance(1);
    expect(h.calls).toEqual([3000, 126000]);
    expect(h.saver.getStatus()).toBe("saved");
  });
});

describe("acknowledgeSaved", () => {
  it("moves failed -> saved and clears the retry timer", async () => {
    const h = setup(["failed"]);
    h.saver.notifyEdit();
    await h.clock.advance(3000);
    expect(h.saver.getStatus()).toBe("failed");
    h.saver.acknowledgeSaved();
    expect(h.saver.getStatus()).toBe("saved");
    expect(h.clock.timers).toEqual([]);
    await h.clock.advance(60000);
    expect(h.calls).toHaveLength(1);
  });

  it("moves halted -> saved", async () => {
    const h = setup(["halt"]);
    h.saver.notifyEdit();
    await h.clock.advance(3000);
    h.saver.acknowledgeSaved();
    expect(h.saver.getStatus()).toBe("saved");
  });

  it("is ignored when dirty", async () => {
    const h = setup();
    h.saver.notifyEdit();
    h.saver.acknowledgeSaved();
    expect(h.saver.getStatus()).toBe("dirty");
    await h.clock.advance(3000);
    expect(h.calls).toEqual([3000]);
  });

  it("is ignored when saving", async () => {
    const h = setup("manual");
    h.saver.notifyEdit();
    await h.clock.advance(3000);
    h.saver.acknowledgeSaved();
    expect(h.saver.getStatus()).toBe("saving");
    await h.settle("saved");
    expect(h.saver.getStatus()).toBe("saved");
  });
});

describe("flush", () => {
  it("saves immediately and cancels the idle timer", async () => {
    const h = setup();
    h.saver.notifyEdit();
    await h.clock.advance(1000);
    await h.saver.flush();
    expect(h.calls).toEqual([1000]);
    expect(h.saver.getStatus()).toBe("saved");
    expect(h.clock.timers).toEqual([]);
    await h.clock.advance(30000);
    expect(h.calls).toHaveLength(1);
  });

  it("is a no-op when saved", async () => {
    const h = setup();
    await h.saver.flush();
    expect(h.calls).toEqual([]);
    expect(h.statuses).toEqual([]);
  });

  it("saves now from failed and cancels the retry timer", async () => {
    const h = setup(["failed", "saved"]);
    h.saver.notifyEdit();
    await h.clock.advance(3000);
    await h.clock.advance(2000);
    await h.saver.flush();
    expect(h.calls).toEqual([3000, 5000]);
    expect(h.saver.getStatus()).toBe("saved");
    expect(h.clock.timers).toEqual([]);
  });

  it("saves now from halted", async () => {
    const h = setup(["halt", "saved"]);
    h.saver.notifyEdit();
    await h.clock.advance(3000);
    await h.saver.flush();
    expect(h.calls).toHaveLength(2);
    expect(h.saver.getStatus()).toBe("saved");
  });

  it("awaits an in-flight save without starting a second one", async () => {
    const h = setup("manual");
    h.saver.notifyEdit();
    await h.clock.advance(3000);
    let done = false;
    const p = h.saver.flush().then(() => {
      done = true;
    });
    await tick();
    expect(done).toBe(false);
    await h.settle("saved");
    await p;
    expect(done).toBe(true);
    expect(h.calls).toHaveLength(1);
  });

  it("also awaits the follow-up save for edits made during the in-flight save", async () => {
    const h = setup("manual");
    h.saver.notifyEdit();
    await h.clock.advance(3000);
    h.saver.notifyEdit();
    let done = false;
    const p = h.saver.flush().then(() => {
      done = true;
    });
    await h.settle("saved");
    expect(h.calls).toHaveLength(2);
    expect(done).toBe(false);
    await h.settle("saved");
    await p;
    expect(done).toBe(true);
    expect(h.saver.getStatus()).toBe("saved");
    expect(h.clock.timers).toEqual([]);
    expect(h.maxActive()).toBe(1);
  });
});

describe("concurrency", () => {
  it("never runs two saves at once under mixed edits, flushes and failures", async () => {
    const h = setup("manual");
    const outcomes: Outcome[] = ["failed", "saved", "throw", "halt", "saved", "failed", "saved"];
    for (let round = 0; round < 40; round += 1) {
      h.saver.notifyEdit();
      await h.clock.advance(round % 4 === 0 ? 3000 : 700);
      if (round % 7 === 0) void h.saver.flush();
      if (h.pending() > 0 && round % 2 === 0) {
        await h.settle(outcomes[round % outcomes.length]!);
      }
      expect(h.pending()).toBeLessThanOrEqual(1);
    }
    expect(h.maxActive()).toBe(1);
  });
});

describe("dispose", () => {
  it("clears the idle timer and emits no further status changes", async () => {
    const h = setup();
    h.saver.notifyEdit();
    h.saver.dispose();
    expect(h.clock.timers).toEqual([]);
    await h.clock.advance(60000);
    expect(h.calls).toEqual([]);
    expect(h.statuses).toEqual(["dirty"]);
  });

  it("clears the retry timer", async () => {
    const h = setup(["failed"]);
    h.saver.notifyEdit();
    await h.clock.advance(3000);
    h.saver.dispose();
    expect(h.clock.timers).toEqual([]);
    await h.clock.advance(60000);
    expect(h.calls).toHaveLength(1);
  });

  it("ignores notifyEdit, flush and acknowledgeSaved afterwards", async () => {
    const h = setup();
    h.saver.dispose();
    h.saver.notifyEdit();
    await h.saver.flush();
    h.saver.acknowledgeSaved();
    h.saver.dispose();
    expect(h.clock.timers).toEqual([]);
    expect(h.calls).toEqual([]);
    expect(h.statuses).toEqual([]);
  });

  it("does not throw or schedule when an in-flight save resolves after dispose", async () => {
    for (const outcome of ["saved", "failed", "halt", "throw"] as const) {
      const h = setup("manual");
      h.saver.notifyEdit();
      await h.clock.advance(3000);
      h.saver.notifyEdit(); // edit during the save
      const before = [...h.statuses];
      h.saver.dispose();
      await h.settle(outcome);
      expect(h.statuses).toEqual(before);
      expect(h.clock.timers).toEqual([]);
      expect(h.calls).toHaveLength(1);
    }
  });
});
