import { describe, it, expect, vi } from "vitest";
import fc from "fast-check";
import {
  DELIVERY_RETRY_MS,
  createDispatcher,
  deliveryOutcome,
  isDueNow,
  isWithinDeliveryWindow,
  type DispatchStore,
  type DueReminder,
  type NewNotification,
  type ReminderContext,
} from "./dispatch";
import {
  buildReminderMessage,
  createNoopEmailSender,
  createResendEmailSender,
  type EmailMessage,
  type EmailSender,
} from "./email";
import { DELIVERY_WINDOW_MS, type ReminderTargetType } from "./types";

const T0 = new Date("2026-06-01T12:00:00.000Z");
const MIN = 60_000;

// --- fakes -----------------------------------------------------------------

interface FakeReminder extends DueReminder {
  status: "active" | "delivered" | "failed";
  claimed: boolean;
  deliveredAt: Date | null;
}

class FakeStore implements DispatchStore {
  reminders = new Map<string, FakeReminder>();
  notifications: NewNotification[] = [];
  /** Reminder ids whose target no longer exists. */
  missingTargets = new Set<string>();
  /** Reminder ids for which loadContext throws. */
  throwingContext = new Set<string>();
  /** Reminder ids for which the claim is lost to another worker. */
  lostClaims = new Set<string>();
  failInApp = false;
  /** Runs right after findDue returned (to simulate a cancel in between). */
  afterFindDue: (() => void) | null = null;

  add(id: string, remindAt: Date, targetType: ReminderTargetType = "task"): void {
    this.reminders.set(id, {
      id,
      ownerId: `owner-${id}`,
      targetType,
      targetId: `target-${id}`,
      remindAt,
      status: "active",
      claimed: false,
      deliveredAt: null,
    });
  }

  /** Student cancels the reminder: the row is deleted. */
  cancel(id: string): void {
    this.reminders.delete(id);
  }

  async findDue(now: Date, limit: number): Promise<DueReminder[]> {
    const due = [...this.reminders.values()]
      .filter((r) => r.status === "active" && !r.claimed && r.remindAt <= now)
      .sort((a, b) => a.remindAt.getTime() - b.remindAt.getTime())
      .slice(0, limit)
      .map(({ id, ownerId, targetType, targetId, remindAt }) => ({
        id,
        ownerId,
        targetType,
        targetId,
        remindAt,
      }));
    this.afterFindDue?.();
    return due;
  }

  async claim(id: string): Promise<boolean> {
    const r = this.reminders.get(id);
    if (!r || r.status !== "active" || r.claimed || this.lostClaims.has(id)) return false;
    r.claimed = true;
    return true;
  }

  async loadContext(reminder: DueReminder): Promise<ReminderContext | null> {
    if (this.throwingContext.has(reminder.id)) throw new Error("database unavailable");
    if (this.missingTargets.has(reminder.id)) return null;
    return {
      ownerId: reminder.ownerId,
      ownerEmail: `${reminder.id}@example.test`,
      ownerName: "Sam",
      targetTitle: `Title of ${reminder.id}`,
      targetType: reminder.targetType,
      targetDue: null,
    };
  }

  async createNotification(n: NewNotification): Promise<void> {
    if (this.failInApp) throw new Error("in-app down");
    // Mirrors the unique-per-reminder index: a repeat is a success without a new row.
    if (this.notifications.some((x) => x.reminderId === n.reminderId)) return;
    this.notifications.push(n);
  }

  async markDelivered(id: string, now: Date): Promise<void> {
    const r = this.reminders.get(id);
    if (r) {
      r.status = "delivered";
      r.deliveredAt = now;
    }
  }

  async release(id: string): Promise<void> {
    const r = this.reminders.get(id);
    if (r) r.claimed = false;
  }

  async markFailed(id: string): Promise<void> {
    const r = this.reminders.get(id);
    if (r) {
      r.status = "failed";
      r.claimed = false;
    }
  }

  get(id: string): FakeReminder {
    const r = this.reminders.get(id);
    if (!r) throw new Error(`no reminder ${id}`);
    return r;
  }
}

class FakeEmail implements EmailSender {
  sent: EmailMessage[] = [];
  fail = false;
  async send(message: EmailMessage): Promise<void> {
    if (this.fail) throw new Error("smtp down");
    this.sent.push(message);
  }
}

function setup(start: Date = T0) {
  const store = new FakeStore();
  const email = new FakeEmail();
  let current = start;
  const clock = {
    set: (d: Date) => {
      current = d;
    },
    advance: (ms: number) => {
      current = new Date(current.getTime() + ms);
    },
  };
  const dispatcher = createDispatcher({ store, email, now: () => current });
  return { store, email, clock, dispatcher };
}

const at = (offsetMs: number) => new Date(T0.getTime() + offsetMs);

// --- pure helpers ----------------------------------------------------------

describe("pure delivery rules", () => {
  it("isDueNow is remindAt <= now", () => {
    expect(isDueNow(at(0), T0)).toBe(true);
    expect(isDueNow(at(-1), T0)).toBe(true);
    expect(isDueNow(at(1), T0)).toBe(false);
  });

  it("deliveryOutcome is delivered iff at least one channel succeeded", () => {
    expect(deliveryOutcome({ inApp: true, email: true })).toBe("delivered");
    expect(deliveryOutcome({ inApp: true, email: false })).toBe("delivered");
    expect(deliveryOutcome({ inApp: false, email: true })).toBe("delivered");
    expect(deliveryOutcome({ inApp: false, email: false })).toBe("none");
  });

  it("isWithinDeliveryWindow accepts 0..60 s after the reminder time", () => {
    expect(isWithinDeliveryWindow(T0, at(0))).toBe(true);
    expect(isWithinDeliveryWindow(T0, at(DELIVERY_WINDOW_MS))).toBe(true);
    expect(isWithinDeliveryWindow(T0, at(DELIVERY_WINDOW_MS + 1))).toBe(false);
    expect(isWithinDeliveryWindow(T0, at(-1))).toBe(false);
  });
});

// Feature: student-digital-notebook, Property 23: Cancelled reminders are never delivered
// Validates: Requirements 13.6
describe("Property 23: cancelled reminders are never delivered", () => {
  const reminderSet = fc
    .array(
      fc.record({
        // Minutes relative to now: negative or zero = due, positive = future.
        offsetMin: fc.integer({ min: -180, max: 180 }),
        cancelled: fc.boolean(),
      }),
      { minLength: 0, maxLength: 25 }
    )
    .map((items) => items.map((item, i) => ({ ...item, id: `r${i}` })));

  it("delivers each remaining due reminder exactly once and nothing else", async () => {
    await fc.assert(
      fc.asyncProperty(reminderSet, async (items) => {
        const { store, email, dispatcher } = setup();
        for (const item of items) store.add(item.id, at(item.offsetMin * MIN));
        for (const item of items) if (item.cancelled) store.cancel(item.id);

        const summary = await dispatcher.runOnce();

        const expected = items.filter((i) => i.offsetMin <= 0 && !i.cancelled).map((i) => i.id);
        const notified = store.notifications.map((n) => n.reminderId).sort();
        const mailed = email.sent.map((m) => m.to.replace("@example.test", "")).sort();

        expect(notified).toEqual([...expected].sort());
        expect(mailed).toEqual([...expected].sort());
        expect(summary.examined).toBe(expected.length);
        expect(summary.delivered).toBe(expected.length);
        expect(summary.skipped + summary.failed + summary.retried).toBe(0);

        for (const item of items) {
          if (item.cancelled) {
            expect(store.reminders.has(item.id)).toBe(false);
          } else if (item.offsetMin > 0) {
            // Future reminders are untouched.
            const r = store.get(item.id);
            expect(r.status).toBe("active");
            expect(r.claimed).toBe(false);
          } else {
            expect(store.get(item.id).status).toBe("delivered");
          }
        }

        // A second run never double-delivers.
        const again = await dispatcher.runOnce();
        expect(again.examined).toBe(0);
        expect(store.notifications).toHaveLength(expected.length);
        expect(email.sent).toHaveLength(expected.length);
      })
    );
  });

  it("skips a reminder whose claim is lost, with no notification and no email", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.boolean(), { minLength: 1, maxLength: 15 }),
        async (lostFlags) => {
          const { store, email, dispatcher } = setup();
          lostFlags.forEach((lost, i) => {
            store.add(`r${i}`, at(-i * MIN));
            if (lost) store.lostClaims.add(`r${i}`);
          });

          const summary = await dispatcher.runOnce();

          const kept = lostFlags.map((l, i) => (l ? null : `r${i}`)).filter((x) => x !== null);
          const lostCount = lostFlags.length - kept.length;
          expect(summary.skipped).toBe(lostCount);
          expect(summary.delivered).toBe(kept.length);
          expect(store.notifications.map((n) => n.reminderId).sort()).toEqual([...kept].sort());
          expect(email.sent).toHaveLength(kept.length);
        }
      )
    );
  });

  it("skips a reminder cancelled between findDue and claim", async () => {
    const { store, email, dispatcher } = setup();
    store.add("keep", at(-2 * MIN));
    store.add("cancelled-late", at(-1 * MIN));
    store.afterFindDue = () => store.cancel("cancelled-late");

    const summary = await dispatcher.runOnce();

    expect(summary).toEqual({ examined: 2, delivered: 1, failed: 0, retried: 0, skipped: 1 });
    expect(store.notifications.map((n) => n.reminderId)).toEqual(["keep"]);
    expect(email.sent.map((m) => m.to)).toEqual(["keep@example.test"]);
  });
});

// --- integration-style tests (18.5, R13.8) ---------------------------------

describe("dispatch channels (R13.8)", () => {
  it("delivers in the same run in which the reminder time is reached", async () => {
    const { store, email, clock, dispatcher } = setup(at(-1000));
    store.add("a", T0);

    expect(await dispatcher.runOnce()).toMatchObject({ examined: 0, delivered: 0 });

    clock.set(T0);
    const summary = await dispatcher.runOnce();
    expect(summary).toEqual({ examined: 1, delivered: 1, failed: 0, retried: 0, skipped: 0 });
    expect(store.notifications).toHaveLength(1);
    expect(email.sent).toHaveLength(1);
  });

  it("delivers a reminder due at T within 60 s when a run happens at T..T+60s", async () => {
    for (const lateMs of [0, 1000, 30_000, 59_999, 60_000]) {
      const { store, clock, dispatcher } = setup();
      store.add("a", T0);
      clock.set(at(lateMs));
      await dispatcher.runOnce();
      const r = store.get("a");
      expect(r.status).toBe("delivered");
      expect(r.deliveredAt).not.toBeNull();
      expect(isWithinDeliveryWindow(T0, r.deliveredAt as Date)).toBe(true);
    }
  });

  it("writes a plain in-app notification and an email for the owner", async () => {
    const { store, email, dispatcher } = setup();
    store.add("a", T0, "event");
    await dispatcher.runOnce();
    expect(store.notifications[0]).toMatchObject({
      ownerId: "owner-a",
      reminderId: "a",
      title: "Reminder: Title of a",
    });
    expect(store.notifications[0].body).toContain("event");
    expect(email.sent[0].to).toBe("a@example.test");
    expect(email.sent[0].subject).toBe("Reminder: Title of a");
  });

  it("is delivered when only the email fails (in-app succeeded)", async () => {
    const { store, email, dispatcher } = setup();
    email.fail = true;
    store.add("a", T0);
    const summary = await dispatcher.runOnce();
    expect(summary.delivered).toBe(1);
    expect(store.get("a").status).toBe("delivered");
    expect(store.notifications).toHaveLength(1);
  });

  it("is delivered when only the in-app channel fails (email succeeded)", async () => {
    const { store, email, dispatcher } = setup();
    store.failInApp = true;
    store.add("a", T0);
    const summary = await dispatcher.runOnce();
    expect(summary.delivered).toBe(1);
    expect(store.get("a").status).toBe("delivered");
    expect(email.sent).toHaveLength(1);
  });

  it("releases for retry when both channels fail within 5 minutes, then delivers once they work", async () => {
    const { store, email, clock, dispatcher } = setup();
    store.failInApp = true;
    email.fail = true;
    store.add("a", T0);

    clock.advance(DELIVERY_RETRY_MS - 1000);
    const first = await dispatcher.runOnce();
    expect(first).toEqual({ examined: 1, delivered: 0, failed: 0, retried: 1, skipped: 0 });
    expect(store.get("a")).toMatchObject({ status: "active", claimed: false });

    store.failInApp = false;
    email.fail = false;
    clock.advance(1000 - 1);
    const second = await dispatcher.runOnce();
    expect(second).toEqual({ examined: 1, delivered: 1, failed: 0, retried: 0, skipped: 0 });
    expect(store.get("a").status).toBe("delivered");
    expect(store.notifications).toHaveLength(1);
    expect(email.sent).toHaveLength(1);
  });

  it("marks the reminder failed when both channels fail after 5 minutes", async () => {
    const { store, email, clock, dispatcher } = setup();
    store.failInApp = true;
    email.fail = true;
    store.add("a", T0);
    clock.advance(DELIVERY_RETRY_MS);

    const summary = await dispatcher.runOnce();
    expect(summary).toEqual({ examined: 1, delivered: 0, failed: 1, retried: 0, skipped: 0 });
    expect(store.get("a").status).toBe("failed");
    expect((await dispatcher.runOnce()).examined).toBe(0);
  });

  it("marks the reminder failed when the target or owner is gone", async () => {
    const { store, email, dispatcher } = setup();
    store.add("a", T0);
    store.missingTargets.add("a");
    const summary = await dispatcher.runOnce();
    expect(summary).toEqual({ examined: 1, delivered: 0, failed: 1, retried: 0, skipped: 0 });
    expect(store.get("a").status).toBe("failed");
    expect(store.notifications).toHaveLength(0);
    expect(email.sent).toHaveLength(0);
  });

  it("keeps going when one reminder throws", async () => {
    const { store, dispatcher } = setup();
    for (const id of ["a", "b", "c", "d"]) store.add(id, at(-MIN));
    store.throwingContext.add("b");

    const summary = await dispatcher.runOnce();
    expect(summary.examined).toBe(4);
    expect(summary.delivered).toBe(3);
    expect(summary.retried).toBe(1);
    expect(store.get("b")).toMatchObject({ status: "active", claimed: false });
  });

  it("does not throw when loading due reminders fails", async () => {
    const store = new FakeStore();
    store.findDue = async () => {
      throw new Error("down");
    };
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const dispatcher = createDispatcher({ store, email: new FakeEmail(), now: () => T0 });
    expect(await dispatcher.runOnce()).toEqual({
      examined: 0,
      delivered: 0,
      failed: 0,
      retried: 0,
      skipped: 0,
    });
    spy.mockRestore();
  });

  it("falls back to the in-app channel when email is not configured", async () => {
    const store = new FakeStore();
    store.add("a", T0);
    const dispatcher = createDispatcher({
      store,
      email: createNoopEmailSender(),
      now: () => T0,
    });
    expect((await dispatcher.runOnce()).delivered).toBe(1);
    expect(store.notifications).toHaveLength(1);
  });
});

// --- email sender ----------------------------------------------------------

describe("createResendEmailSender", () => {
  const MESSAGE: EmailMessage = { to: "sam@example.test", subject: "Subj", text: "Body" };
  const KEY = "re_SECRET_KEY_123";

  function fakeFetch(respond: () => Response) {
    const fn = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => respond());
    return { fn, impl: fn as unknown as typeof fetch };
  }

  it("posts the documented payload with the bearer key", async () => {
    const { fn, impl } = fakeFetch(() => new Response("{}", { status: 200 }));
    const sender = createResendEmailSender({ apiKey: KEY, from: "noreply@jotti.app", fetchImpl: impl });
    await sender.send(MESSAGE);

    expect(fn).toHaveBeenCalledTimes(1);
    const [url, init] = fn.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init?.method).toBe("POST");
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({
      from: "noreply@jotti.app",
      to: ["sam@example.test"],
      subject: "Subj",
      text: "Body",
    });
  });

  it("rejects on a non-2xx response without leaking the key", async () => {
    for (const status of [400, 401, 429, 500]) {
      const { impl } = fakeFetch(() => new Response(`bad key ${KEY}`, { status }));
      const sender = createResendEmailSender({ apiKey: KEY, from: "a@b.test", fetchImpl: impl });
      const error = await sender.send(MESSAGE).then(
        () => null,
        (e: unknown) => e
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain(KEY);
      expect((error as Error).message).toContain(String(status));
    }
  });

  it("rejects without leaking the key when the network fails", async () => {
    const impl = (async () => {
      throw new Error(`socket closed for Bearer ${KEY}`);
    }) as unknown as typeof fetch;
    const sender = createResendEmailSender({ apiKey: KEY, from: "a@b.test", fetchImpl: impl });
    const error = await sender.send(MESSAGE).then(
      () => null,
      (e: unknown) => e
    );
    expect((error as Error).message).not.toContain(KEY);
  });

  it("aborts and rejects after the timeout", async () => {
    const impl = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    const sender = createResendEmailSender({
      apiKey: KEY,
      from: "a@b.test",
      fetchImpl: impl,
      timeoutMs: 20,
    });
    await expect(sender.send(MESSAGE)).rejects.toThrow("timed out");
  });
});

describe("createNoopEmailSender", () => {
  it("rejects with 'Email is not configured'", async () => {
    await expect(
      createNoopEmailSender().send({ to: "a@b.test", subject: "s", text: "t" })
    ).rejects.toThrow("Email is not configured");
  });
});

// --- message builder -------------------------------------------------------

// eslint-disable-next-line no-control-regex
const HAS_CONTROL = /[\u0000-\u001F\u007F-\u009F]/;

describe("buildReminderMessage", () => {
  it("builds plain text for a task", () => {
    const m = buildReminderMessage({
      targetType: "task",
      targetTitle: "Read chapter 4",
      remindAt: new Date("2026-06-01T12:00:00.000Z"),
      ownerName: "Sam",
    });
    expect(m.title).toBe("Reminder: Read chapter 4");
    expect(m.subject).toBe(m.title);
    expect(m.body).toContain('task "Read chapter 4"');
    expect(m.body).toContain("2026-06-01 12:00 UTC");
    expect(m.text).toContain("Hi Sam,");
    expect(m.text).toContain(m.body);
  });

  it("strips control characters and caps the title at 200 characters", () => {
    const m = buildReminderMessage({
      targetType: "goal",
      targetTitle: `Line1\nLine2\u0000\u0007${"x".repeat(500)}`,
      remindAt: T0,
      ownerName: "Sam\r\nBcc: evil",
    });
    expect(HAS_CONTROL.test(m.title)).toBe(false);
    expect(HAS_CONTROL.test(m.subject)).toBe(false);
    expect(HAS_CONTROL.test(m.body)).toBe(false);
    expect(m.title.length).toBeLessThanOrEqual(200);
    expect(m.title.startsWith("Reminder: Line1 Line2")).toBe(true);
    expect(m.text.split("\n")[0]).toBe("Hi Sam Bcc: evil,");
  });

  it("falls back to 'Untitled' for an empty title", () => {
    const m = buildReminderMessage({
      targetType: "event",
      targetTitle: " \n ",
      remindAt: T0,
      ownerName: "",
    });
    expect(m.title).toBe("Reminder: Untitled");
    expect(m.text.startsWith("Hi,")).toBe(true);
  });

  it("always yields a valid notification for any title", () => {
    const chunk = fc.oneof(
      fc.string({ maxLength: 8 }),
      fc.constantFrom("\u0000", "\n", "\t", "\u0085", "\u2028", "\u007f")
    );
    const title = fc.array(chunk, { maxLength: 120 }).map((parts) => parts.join(""));
    fc.assert(
      fc.property(title, fc.constantFrom<ReminderTargetType>("task", "event", "goal"), (t, type) => {
        const m = buildReminderMessage({ targetType: type, targetTitle: t, remindAt: T0, ownerName: "N" });
        expect(m.title.trim().length).toBeGreaterThan(0);
        expect(Array.from(m.title).length).toBeLessThanOrEqual(200);
        expect(m.body.length).toBeLessThanOrEqual(1000);
        expect(HAS_CONTROL.test(m.title)).toBe(false);
        expect(HAS_CONTROL.test(m.subject)).toBe(false);
      })
    );
  });
});
