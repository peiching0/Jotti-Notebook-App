import { describe, it, expect } from "vitest";
import { NOT_AUTHENTICATED } from "@/lib/services/organization/service";
import {
  canDeleteTopLevel,
  canModify,
  canShare,
  createSharingService,
  type SharingStore,
  type StoreError,
} from "./service";
import type {
  AccessLevel,
  EffectiveAccess,
  Recipient,
  ShareItemType,
  SharedNotebook,
  SharedWithMe,
} from "./types";

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

const ME = uuid(1);
const BOB = uuid(2);
const CAROL = uuid(3);
const NOTEBOOK = uuid(100);
const PAGE = uuid(101);
const FOREIGN_NOTEBOOK = uuid(200);

interface StoredShare {
  id: string;
  itemType: ShareItemType;
  itemId: string;
  recipientId: string;
  level: AccessLevel;
  owner: string;
}

interface FakeOptions {
  failWith?: StoreError;
  /** Items the signed-in student owns. */
  owned?: string[];
  accounts?: Record<string, string>;
  shares?: StoredShare[];
  sharedWithMe?: SharedWithMe[];
  notebooks?: Record<string, SharedNotebook>;
}

/**
 * An in-memory store for the signed-in student (ME). Accounts map email to
 * profile id. Shares are unique per (item, recipient) and only ME's shares can
 * be changed, as under Row Level Security.
 */
function makeStore(options: FakeOptions = {}) {
  const owned = new Set(options.owned ?? [NOTEBOOK, PAGE]);
  const accounts: Record<string, string> = options.accounts ?? {
    "me@example.com": ME,
    "bob@example.com": BOB,
    "carol@example.com": CAROL,
  };
  const shares: StoredShare[] = [...(options.shares ?? [])];
  const calls: string[] = [];
  const failure = options.failWith ?? null;
  let counter = 0;

  const store: SharingStore = {
    async currentUserId() {
      calls.push("currentUserId");
      return failure ? { userId: null, error: failure } : { userId: ME, error: null };
    },
    async ownsItem(itemType, itemId) {
      calls.push("ownsItem");
      if (failure) return { owns: false, error: failure };
      return { owns: owned.has(itemId), error: null };
    },
    async findProfileIdByEmail(email) {
      calls.push("findProfileIdByEmail");
      if (failure) return { profileId: null, error: failure };
      return { profileId: accounts[email] ?? null, error: null };
    },
    async insertShare({ itemType, itemId, recipientId, level }) {
      calls.push("insertShare");
      if (failure) return { shareId: null, error: failure };
      if (
        shares.some(
          (s) => s.itemType === itemType && s.itemId === itemId && s.recipientId === recipientId
        )
      ) {
        return { shareId: null, error: { code: "23505", message: "duplicate" } };
      }
      counter += 1;
      const id = uuid(1000 + counter);
      shares.push({ id, itemType, itemId, recipientId, level, owner: ME });
      return { shareId: id, error: null };
    },
    async updateShareLevelForRecipient({ itemType, itemId, recipientId, level }) {
      calls.push("updateShareLevelForRecipient");
      const share = shares.find(
        (s) =>
          s.owner === ME &&
          s.itemType === itemType &&
          s.itemId === itemId &&
          s.recipientId === recipientId
      );
      if (!share) return { shareId: null, error: null };
      share.level = level;
      return { shareId: share.id, error: null };
    },
    async updateShareLevel(shareId, level) {
      calls.push("updateShareLevel");
      if (failure) return { updated: false, error: failure };
      const share = shares.find((s) => s.id === shareId && s.owner === ME);
      if (!share) return { updated: false, error: null };
      share.level = level;
      return { updated: true, error: null };
    },
    async deleteShare(shareId) {
      calls.push("deleteShare");
      if (failure) return { deleted: false, error: failure };
      const index = shares.findIndex((s) => s.id === shareId && s.owner === ME);
      if (index < 0) return { deleted: false, error: null };
      shares.splice(index, 1);
      return { deleted: true, error: null };
    },
    async listRecipients(itemType, itemId) {
      calls.push("listRecipients");
      if (failure) return { data: null, error: failure };
      const emailOf = (id: string) =>
        Object.entries(accounts).find(([, profile]) => profile === id)?.[0] ?? "";
      const data: Recipient[] = shares
        .filter((s) => s.owner === ME && s.itemType === itemType && s.itemId === itemId)
        .map((s) => ({
          shareId: s.id,
          recipientId: s.recipientId,
          email: emailOf(s.recipientId),
          displayName: emailOf(s.recipientId).split("@")[0],
          level: s.level,
        }));
      return { data, error: null };
    },
    async listSharedWithMe() {
      calls.push("listSharedWithMe");
      if (failure) return { data: null, error: failure };
      return { data: [...(options.sharedWithMe ?? [])], error: null };
    },
    async loadSharedNotebook(notebookId) {
      calls.push("loadSharedNotebook");
      if (failure) return { notebook: null, error: failure };
      return { notebook: options.notebooks?.[notebookId] ?? null, error: null };
    },
  };

  return { store, shares, calls };
}

const input = (overrides: Partial<{ itemId: string; recipientEmail: string; level: AccessLevel }> = {}) => ({
  itemType: "notebook" as const,
  itemId: NOTEBOOK,
  recipientEmail: "bob@example.com",
  level: "view" as const,
  ...overrides,
});

describe("share", () => {
  it("creates a share for a registered email on an owned item (R10.1)", async () => {
    const { store, shares } = makeStore();
    const result = await createSharingService(store).share(input({ level: "edit" }));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({ recipientId: BOB, email: "bob@example.com", level: "edit" });
    expect(shares).toHaveLength(1);
    expect(shares[0]).toMatchObject({ itemId: NOTEBOOK, recipientId: BOB, level: "edit" });
  });

  it("shares a page as well as a notebook", async () => {
    const { store, shares } = makeStore();
    const result = await createSharingService(store).share({
      itemType: "page",
      itemId: PAGE,
      recipientEmail: "bob@example.com",
      level: "view",
    });
    expect(result.ok).toBe(true);
    expect(shares[0]).toMatchObject({ itemType: "page", itemId: PAGE });
  });

  it("normalizes the email before the lookup", async () => {
    const { store, shares } = makeStore();
    const result = await createSharingService(store).share(
      input({ recipientEmail: "  Bob@Example.COM " })
    );
    expect(result.ok).toBe(true);
    expect(shares).toHaveLength(1);
  });

  it("rejects a non-owner before looking up the email (R10.4)", async () => {
    const { store, shares, calls } = makeStore();
    const result = await createSharingService(store).share(input({ itemId: FOREIGN_NOTEBOOK }));

    expect(result).toEqual({
      ok: false,
      error: { code: "not_authorized", message: "Only the owner can share this item.", field: undefined },
    });
    expect(calls).not.toContain("findProfileIdByEmail");
    expect(calls).not.toContain("insertShare");
    expect(shares).toHaveLength(0);
  });

  it("treats a malformed item id like a non-owner and never looks up the email", async () => {
    const { store, calls } = makeStore();
    const result = await createSharingService(store).share(input({ itemId: "not-a-uuid" }));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("not_authorized");
    expect(calls).not.toContain("findProfileIdByEmail");
  });

  it("rejects an unregistered email and creates no share (R10.2)", async () => {
    const { store, shares, calls } = makeStore();
    const result = await createSharingService(store).share(
      input({ recipientEmail: "nobody@example.com" })
    );

    expect(result).toEqual({
      ok: false,
      error: {
        code: "validation",
        message: "No account exists for that email address.",
        field: "recipientEmail",
      },
    });
    expect(calls).not.toContain("insertShare");
    expect(shares).toHaveLength(0);
  });

  it("rejects sharing with yourself and creates no share (R10.3)", async () => {
    const { store, shares, calls } = makeStore();
    const result = await createSharingService(store).share(
      input({ recipientEmail: "ME@example.com" })
    );

    expect(result).toEqual({
      ok: false,
      error: {
        code: "validation",
        message: "You can't share an item with yourself.",
        field: "recipientEmail",
      },
    });
    expect(calls).not.toContain("insertShare");
    expect(shares).toHaveLength(0);
  });

  it("rejects an invalid access level or item type without touching the store", async () => {
    const { store, calls } = makeStore();
    const service = createSharingService(store);

    const badLevel = await service.share(input({ level: "admin" as AccessLevel }));
    expect(badLevel.ok).toBe(false);
    if (!badLevel.ok) expect(badLevel.error).toMatchObject({ code: "validation", field: "level" });

    const badType = await service.share({ ...input(), itemType: "section" as ShareItemType });
    expect(badType.ok).toBe(false);
    if (!badType.ok) expect(badType.error).toMatchObject({ code: "validation", field: "itemType" });

    expect(calls).toEqual([]);
  });

  it("rejects a malformed email on the recipientEmail field", async () => {
    const { store, calls } = makeStore();
    for (const bad of ["", "   ", "bob", "bob@", "@example.com", "a b@example.com"]) {
      const result = await createSharingService(store).share(input({ recipientEmail: bad }));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatchObject({ code: "validation", field: "recipientEmail" });
      }
    }
    expect(calls).not.toContain("findProfileIdByEmail");
    expect(calls).not.toContain("insertShare");
  });

  it("changes the level when the item is shared again with the same student", async () => {
    const { store, shares } = makeStore();
    const service = createSharingService(store);

    const first = await service.share(input({ level: "view" }));
    const second = await service.share(input({ level: "edit" }));

    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.value.shareId).toBe(first.value.shareId);
    expect(second.value.level).toBe("edit");
    expect(shares).toHaveLength(1);
    expect(shares[0].level).toBe("edit");
  });

  it("maps an RLS denial on insert to not_authorized", async () => {
    const { store } = makeStore();
    store.insertShare = async () => ({
      shareId: null,
      error: { code: "42501", message: "denied" },
    });
    const result = await createSharingService(store).share(input());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_authorized");
  });

  it("maps other insert failures to service_unavailable", async () => {
    const { store } = makeStore();
    store.insertShare = async () => ({
      shareId: null,
      error: { code: "08006", message: "down" },
    });
    const result = await createSharingService(store).share(input());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("service_unavailable");
  });

  it("reports a store failure as service_unavailable and a signed-out caller as not_authorized", async () => {
    const down = makeStore({ failWith: { code: "08006", message: "down" } });
    const failed = await createSharingService(down.store).share(input());
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.code).toBe("service_unavailable");

    const signedOut = makeStore({ failWith: { code: NOT_AUTHENTICATED, message: "no" } });
    const denied = await createSharingService(signedOut.store).share(input());
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.code).toBe("not_authorized");
  });
});

describe("listRecipients", () => {
  it("returns each recipient and level to the owner (R10.5)", async () => {
    const { store } = makeStore();
    const service = createSharingService(store);
    await service.share(input({ recipientEmail: "bob@example.com", level: "view" }));
    await service.share(input({ recipientEmail: "carol@example.com", level: "edit" }));

    const result = await service.listRecipients("notebook", NOTEBOOK);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((r) => [r.email, r.level])).toEqual([
      ["bob@example.com", "view"],
      ["carol@example.com", "edit"],
    ]);
  });

  it("returns an empty list when nothing is shared", async () => {
    const { store } = makeStore();
    const result = await createSharingService(store).listRecipients("notebook", NOTEBOOK);
    expect(result).toEqual({ ok: true, value: [] });
  });

  it("is owner only and does not query recipients for a non-owner", async () => {
    const { store, calls } = makeStore();
    const result = await createSharingService(store).listRecipients(
      "notebook",
      FOREIGN_NOTEBOOK
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_authorized");
    expect(calls).not.toContain("listRecipients");
  });

  it("rejects a malformed id or type as not_authorized", async () => {
    const { store } = makeStore();
    const service = createSharingService(store);
    const badId = await service.listRecipients("notebook", "nope");
    const badType = await service.listRecipients("section" as ShareItemType, NOTEBOOK);
    for (const result of [badId, badType]) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("not_authorized");
    }
  });
});

describe("revoke and updateLevel", () => {
  it("removes the share (R10.6)", async () => {
    const { store, shares } = makeStore();
    const service = createSharingService(store);
    const granted = await service.share(input());
    expect(granted.ok).toBe(true);
    if (!granted.ok) return;

    const result = await service.revoke(granted.value.shareId);
    expect(result).toEqual({ ok: true, value: null });
    expect(shares).toHaveLength(0);
  });

  it("reports a missing share, a foreign share and a malformed id identically", async () => {
    const foreign: StoredShare = {
      id: uuid(900),
      itemType: "notebook",
      itemId: FOREIGN_NOTEBOOK,
      recipientId: CAROL,
      level: "view",
      owner: BOB,
    };
    const { store, shares } = makeStore({ shares: [foreign] });
    const service = createSharingService(store);

    const missing = await service.revoke(uuid(901));
    const notMine = await service.revoke(foreign.id);
    const malformed = await service.revoke("not-a-uuid");

    expect(missing.ok).toBe(false);
    expect(notMine).toEqual(missing);
    expect(malformed).toEqual(missing);
    if (!missing.ok) {
      expect(missing.error.code).toBe("not_authorized");
      expect(missing.error.message).toBe("You can't change this share.");
    }
    expect(shares).toEqual([foreign]);
  });

  it("changes a level, and reports the same error for a missing share", async () => {
    const { store, shares } = makeStore();
    const service = createSharingService(store);
    const granted = await service.share(input({ level: "view" }));
    if (!granted.ok) throw new Error("setup failed");

    expect(await service.updateLevel(granted.value.shareId, "edit")).toEqual({
      ok: true,
      value: null,
    });
    expect(shares[0].level).toBe("edit");

    const missing = await service.updateLevel(uuid(950), "edit");
    const malformed = await service.updateLevel("bad", "edit");
    expect(missing.ok).toBe(false);
    expect(malformed).toEqual(missing);
    if (!missing.ok) expect(missing.error.message).toBe("You can't change this share.");
  });

  it("validates the level on updateLevel", async () => {
    const { store, calls } = makeStore();
    const result = await createSharingService(store).updateLevel(uuid(1), "owner" as AccessLevel);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatchObject({ code: "validation", field: "level" });
    expect(calls).toEqual([]);
  });
});

describe("listSharedWithMe", () => {
  const item = (n: number, title: string, itemType: ShareItemType = "notebook"): SharedWithMe => ({
    shareId: uuid(300 + n),
    itemType,
    itemId: uuid(400 + n),
    title,
    level: "view",
  });

  it("is empty when nothing is shared", async () => {
    const { store } = makeStore();
    expect(await createSharingService(store).listSharedWithMe()).toEqual({ ok: true, value: [] });
  });

  it("orders by title ignoring case, then by item id", async () => {
    const { store } = makeStore({
      sharedWithMe: [
        item(1, "banana"),
        item(2, "Apple"),
        item(4, "cherry", "page"),
        item(3, "apple"),
      ],
    });
    const result = await createSharingService(store).listSharedWithMe();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((entry) => entry.title)).toEqual(["Apple", "apple", "banana", "cherry"]);
    expect(result.value[0].itemId < result.value[1].itemId).toBe(true);
  });

  it("reports a store failure as service_unavailable", async () => {
    const { store } = makeStore({ failWith: { code: "08006", message: "down" } });
    const result = await createSharingService(store).listSharedWithMe();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("service_unavailable");
  });
});

describe("sharedNotebook", () => {
  const notebook: SharedNotebook = {
    id: FOREIGN_NOTEBOOK,
    name: "Biology",
    level: "view",
    sections: [{ id: uuid(500), name: "Cells", pages: [{ id: uuid(600), title: "Mitosis" }] }],
  };

  it("returns the notebook with its sections and pages", async () => {
    const { store } = makeStore({ notebooks: { [FOREIGN_NOTEBOOK]: notebook } });
    const result = await createSharingService(store).sharedNotebook(FOREIGN_NOTEBOOK);
    expect(result).toEqual({ ok: true, value: notebook });
  });

  it("reports inaccessible, missing and malformed notebooks identically (R10.9)", async () => {
    const { store, calls } = makeStore({ notebooks: { [FOREIGN_NOTEBOOK]: notebook } });
    const service = createSharingService(store);

    const missing = await service.sharedNotebook(uuid(777));
    const malformed = await service.sharedNotebook("../etc");

    expect(missing.ok).toBe(false);
    expect(malformed).toEqual(missing);
    if (!missing.ok) {
      expect(missing.error.code).toBe("not_authorized");
      expect(missing.error.message).toBe("That notebook is not accessible.");
    }
    // The malformed id never reaches the store.
    expect(calls).toEqual(["loadSharedNotebook"]);
  });
});

describe("access helpers", () => {
  const LEVELS: EffectiveAccess[] = ["owner", "edit", "view", "none"];

  it("canModify is true for owner and edit only", () => {
    expect(LEVELS.filter(canModify)).toEqual(["owner", "edit"]);
  });

  it("canShare is true for the owner only", () => {
    expect(LEVELS.filter(canShare)).toEqual(["owner"]);
  });

  it("canDeleteTopLevel is true for the owner only", () => {
    expect(LEVELS.filter(canDeleteTopLevel)).toEqual(["owner"]);
  });
});
