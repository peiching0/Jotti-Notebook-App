import { describe, it, expect } from "vitest";
import type { Result } from "@/lib/core/result";
import type { Notification } from "@/lib/reminders/types";
import {
  clampLimit,
  createNotificationService,
  describeUnread,
  type NotificationStore,
  type StoreError,
} from "./service";

const ME = "me";
const OTHER = "other";
const NOW = new Date("2026-06-01T12:00:00.000Z");

const NOT_ACCESSIBLE = {
  code: "not_authorized",
  message: "That notification is not accessible.",
  field: undefined,
};

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

interface Stored extends Notification {
  owner: string;
}

function valueOf<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
  return result.value;
}

function errorOf<T>(result: Result<T>) {
  if (result.ok) throw new Error("expected an error result");
  return result.error;
}

function seed(n: number, owner: string, readAt: string | null = null): Stored {
  return {
    id: uuid(n),
    owner,
    title: `Title ${n}`,
    body: "",
    createdAt: new Date(NOW.getTime() - n * 1000).toISOString(),
    readAt,
  };
}

/** Fake store acting as `ME`: other owners' rows are invisible. */
function fakeStore(rows: Stored[], failWith: StoreError | null = null) {
  const calls = { list: [] as number[] };
  const mine = () => rows.filter((r) => r.owner === ME);
  const store: NotificationStore = {
    async list(limit) {
      calls.list.push(limit);
      if (failWith) return { data: null, error: failWith };
      const data = mine()
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit)
        .map(({ owner: _owner, ...n }) => n);
      return { data, error: null };
    },
    async countUnread() {
      if (failWith) return { count: null, error: failWith };
      return { count: mine().filter((r) => r.readAt === null).length, error: null };
    },
    async markRead(id, readAt) {
      if (failWith) return { updated: false, error: failWith };
      const row = mine().find((r) => r.id === id);
      if (row) row.readAt = readAt;
      return { updated: !!row, error: null };
    },
    async markAllRead(readAt) {
      if (failWith) return { error: failWith };
      for (const r of mine()) if (r.readAt === null) r.readAt = readAt;
      return { error: null };
    },
    async remove(id) {
      if (failWith) return { deleted: false, error: failWith };
      const index = rows.findIndex((r) => r.id === id && r.owner === ME);
      if (index >= 0) rows.splice(index, 1);
      return { deleted: index >= 0, error: null };
    },
  };
  return { store, calls };
}

const svc = (rows: Stored[], failWith: StoreError | null = null) => {
  const fake = fakeStore(rows, failWith);
  return { service: createNotificationService(fake.store, () => NOW), ...fake };
};

describe("describeUnread", () => {
  it("describes zero, one and many", () => {
    expect(describeUnread(0)).toBe("No unread notifications");
    expect(describeUnread(1)).toBe("1 unread notification");
    expect(describeUnread(7)).toBe("7 unread notifications");
  });

  it("treats invalid counts as none", () => {
    expect(describeUnread(-3)).toBe("No unread notifications");
    expect(describeUnread(Number.NaN)).toBe("No unread notifications");
  });
});

describe("clampLimit", () => {
  it("defaults to 100 and caps at 200", () => {
    expect(clampLimit(undefined)).toBe(100);
    expect(clampLimit(Number.NaN)).toBe(100);
    expect(clampLimit(5000)).toBe(200);
    expect(clampLimit(0)).toBe(1);
    expect(clampLimit(-4)).toBe(1);
    expect(clampLimit(12.9)).toBe(12);
  });
});

describe("list", () => {
  it("returns only my notifications, newest first", async () => {
    const { service } = svc([seed(3, ME), seed(1, ME), seed(2, OTHER)]);
    const list = valueOf(await service.list());
    expect(list.map((n) => n.id)).toEqual([uuid(1), uuid(3)]);
    expect(list[0]).not.toHaveProperty("owner");
  });

  it("applies the default and the maximum limit", async () => {
    const { service, calls } = svc([]);
    await service.list();
    await service.list({ limit: 9999 });
    await service.list({ limit: 10 });
    expect(calls.list).toEqual([100, 200, 10]);
  });

  it("reports an unavailable service on a store error", async () => {
    const { service } = svc([], { message: "boom" });
    expect(errorOf(await service.list()).code).toBe("service_unavailable");
    expect(errorOf(await service.unreadCount()).code).toBe("service_unavailable");
  });
});

describe("unreadCount", () => {
  it("counts my unread notifications only", async () => {
    const { service } = svc([
      seed(1, ME),
      seed(2, ME, NOW.toISOString()),
      seed(3, ME),
      seed(4, OTHER),
    ]);
    expect(valueOf(await service.unreadCount())).toBe(2);
  });
});

describe("markRead / markAllRead", () => {
  it("marks one notification read", async () => {
    const rows = [seed(1, ME), seed(2, ME)];
    const { service } = svc(rows);
    valueOf(await service.markRead(uuid(1)));
    expect(rows[0].readAt).toBe(NOW.toISOString());
    expect(rows[1].readAt).toBeNull();
  });

  it("marks all of my notifications read and leaves others untouched", async () => {
    const rows = [seed(1, ME), seed(2, ME), seed(3, OTHER)];
    const { service } = svc(rows);
    valueOf(await service.markAllRead());
    expect(rows[0].readAt).toBe(NOW.toISOString());
    expect(rows[1].readAt).toBe(NOW.toISOString());
    expect(rows[2].readAt).toBeNull();
  });

  it("gives the same error for missing, foreign and malformed ids", async () => {
    const rows = [seed(1, OTHER)];
    const { service } = svc(rows);
    for (const id of [uuid(1), uuid(99), "", "not-a-uuid"]) {
      expect(errorOf(await service.markRead(id))).toEqual(NOT_ACCESSIBLE);
    }
    expect(rows[0].readAt).toBeNull();
  });
});

describe("remove", () => {
  it("deletes my notification", async () => {
    const rows = [seed(1, ME), seed(2, ME)];
    const { service } = svc(rows);
    valueOf(await service.remove(uuid(1)));
    expect(rows.map((r) => r.id)).toEqual([uuid(2)]);
  });

  it("gives the same error for missing, foreign and malformed ids", async () => {
    const rows = [seed(1, OTHER)];
    const { service } = svc(rows);
    for (const id of [uuid(1), uuid(99), "", "123"]) {
      expect(errorOf(await service.remove(id))).toEqual(NOT_ACCESSIBLE);
    }
    expect(rows).toHaveLength(1);
  });
});
