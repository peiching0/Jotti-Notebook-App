import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { CHECKLIST_LABEL_MAX, listChecklist, type DocNode } from "@/lib/core/doc";
import {
  createEditorService,
  type PagePatch,
  type PageRecord,
  type PageStore,
} from "./service";

// Feature: student-digital-notebook, Property 25: Checklist, pin, and favorite set exact value
// Validates: Requirements 15.3, 15.4, 15.8, 15.9

const PAGE = "11111111-1111-4111-8111-111111111111";
const OWNER = "99999999-9999-4999-8999-999999999999";
const SECTION = "55555555-5555-4555-8555-555555555555";

/** In-memory page store with optimistic versioning, like the real one. */
function makeStore() {
  let row: PageRecord = {
    id: PAGE,
    ownerId: OWNER,
    sectionId: SECTION,
    title: "Page",
    description: "",
    contentDoc: { type: "doc", content: [] },
    pinned: false,
    favorite: false,
    version: 1,
    lastEditedAt: "2027-01-01T00:00:00Z",
  };
  const store: PageStore = {
    async get(id) {
      return { page: id === PAGE ? row : null, error: null };
    },
    async update(id, patch: PagePatch, expectedVersion) {
      if (id !== PAGE) return { page: null, error: null };
      if (expectedVersion !== undefined && row.version !== expectedVersion) {
        return { page: null, error: null };
      }
      row = {
        ...row,
        contentDoc: patch.contentDoc ?? row.contentDoc,
        pinned: patch.pinned ?? row.pinned,
        favorite: patch.favorite ?? row.favorite,
        version: row.version + 1,
      };
      return { page: row, error: null };
    },
    async insert() {
      return { page: null, error: null };
    },
  };
  return { store, current: () => row };
}

type Op =
  | { kind: "pin"; value: boolean }
  | { kind: "favorite"; value: boolean }
  | { kind: "add"; label: string }
  | { kind: "check"; index: number; value: boolean };

const label = fc.oneof(
  fc.string({ minLength: 0, maxLength: 40 }),
  fc.constantFrom("", "   ", " a ", "a".repeat(CHECKLIST_LABEL_MAX), `  ${"b".repeat(CHECKLIST_LABEL_MAX)}  `),
  fc.constant("c".repeat(CHECKLIST_LABEL_MAX + 1))
);

const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant("pin" as const), value: fc.boolean() }),
  fc.record({ kind: fc.constant("favorite" as const), value: fc.boolean() }),
  fc.record({ kind: fc.constant("add" as const), label }),
  fc.record({ kind: fc.constant("check" as const), index: fc.integer({ min: -1, max: 8 }), value: fc.boolean() })
);

describe("Property 25: checklist, pin, and favorite set exact value", () => {
  it("after any operation sequence the stored values equal the requested values", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 40 }), async (ops) => {
        const { store, current } = makeStore();
        const service = createEditorService(store);

        let pinned = false;
        let favorite = false;
        const model: { label: string; completed: boolean }[] = [];

        for (const step of ops) {
          switch (step.kind) {
            case "pin": {
              const result = await service.setPinned(PAGE, step.value);
              expect(result).toEqual({ ok: true, value: step.value });
              pinned = step.value;
              break;
            }
            case "favorite": {
              const result = await service.setFavorite(PAGE, step.value);
              expect(result).toEqual({ ok: true, value: step.value });
              favorite = step.value;
              break;
            }
            case "add": {
              const trimmed = step.label.trim();
              const result = await service.addChecklistItem(PAGE, step.label);
              if (trimmed.length >= 1 && trimmed.length <= CHECKLIST_LABEL_MAX) {
                expect(result.ok).toBe(true);
                model.push({ label: trimmed, completed: false });
                // The new item is the last one and starts incomplete.
                const items = listChecklist(
                  (result as { ok: true; value: { doc: DocNode } }).value.doc
                );
                expect(items[items.length - 1]).toMatchObject({ label: trimmed, completed: false });
              } else {
                expect(result).toMatchObject({
                  ok: false,
                  error: { code: "validation", field: "label" },
                });
              }
              break;
            }
            case "check": {
              const result = await service.setChecklistItem(PAGE, step.index, step.value);
              if (step.index >= 0 && step.index < model.length) {
                expect(result.ok).toBe(true);
                model[step.index].completed = step.value;
              } else {
                expect(result).toMatchObject({ ok: false, error: { code: "not_found" } });
              }
              break;
            }
          }

          // Stored state matches the model after every step.
          const stored = current();
          expect(stored.pinned).toBe(pinned);
          expect(stored.favorite).toBe(favorite);
          const loaded = await service.loadContent(PAGE);
          expect(loaded.ok).toBe(true);
          if (loaded.ok) {
            expect(listChecklist(loaded.value.doc).map(({ label, completed }) => ({ label, completed }))).toEqual(
              model
            );
          }
        }
      }),
      { numRuns: 100 }
    );
  });

  it("setting a value is idempotent, not a toggle", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.integer({ min: 1, max: 5 }), async (value, repeats) => {
        const { store, current } = makeStore();
        const service = createEditorService(store);

        for (let i = 0; i < repeats; i++) {
          expect(await service.setPinned(PAGE, value)).toEqual({ ok: true, value });
          expect(await service.setFavorite(PAGE, value)).toEqual({ ok: true, value });
          expect(current().pinned).toBe(value);
          expect(current().favorite).toBe(value);
        }

        const added = await service.addChecklistItem(PAGE, "Read chapter 1");
        expect(added.ok).toBe(true);
        for (let i = 0; i < repeats; i++) {
          const result = await service.setChecklistItem(PAGE, 0, value);
          expect(result.ok).toBe(true);
          if (result.ok) expect(listChecklist(result.value.doc)[0].completed).toBe(value);
        }
      }),
      { numRuns: 100 }
    );
  });

  it("pin and favorite are independent of each other", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.boolean(), async (pin, fav) => {
        const { store, current } = makeStore();
        const service = createEditorService(store);
        await service.setPinned(PAGE, pin);
        await service.setFavorite(PAGE, fav);
        expect(current()).toMatchObject({ pinned: pin, favorite: fav });
      }),
      { numRuns: 100 }
    );
  });

  it("new checklist items start incomplete, even after others are completed", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }), async (flags) => {
        const { store } = makeStore();
        const service = createEditorService(store);

        for (const [i, completed] of flags.entries()) {
          const added = await service.addChecklistItem(PAGE, `item ${i}`);
          expect(added.ok).toBe(true);
          if (added.ok) expect(listChecklist(added.value.doc)[i].completed).toBe(false);
          await service.setChecklistItem(PAGE, i, completed);
        }
        const loaded = await service.loadContent(PAGE);
        expect(loaded.ok && listChecklist(loaded.value.doc).map((e) => e.completed)).toEqual(flags);
      }),
      { numRuns: 100 }
    );
  });

  it("rejects non-boolean pin, favorite and completed values without writing", async () => {
    const { store, current } = makeStore();
    const service = createEditorService(store);
    await service.addChecklistItem(PAGE, "x");
    const versionBefore = current().version;

    for (const bad of ["true", 1, null, undefined]) {
      expect(await service.setPinned(PAGE, bad as unknown as boolean)).toMatchObject({
        ok: false,
        error: { code: "validation", field: "pinned" },
      });
      expect(await service.setFavorite(PAGE, bad as unknown as boolean)).toMatchObject({
        ok: false,
        error: { code: "validation", field: "favorite" },
      });
      expect(await service.setChecklistItem(PAGE, 0, bad as unknown as boolean)).toMatchObject({
        ok: false,
        error: { code: "validation", field: "completed" },
      });
    }
    expect(current().version).toBe(versionBefore);
    expect(current().pinned).toBe(false);
    expect(current().favorite).toBe(false);
  });
});
