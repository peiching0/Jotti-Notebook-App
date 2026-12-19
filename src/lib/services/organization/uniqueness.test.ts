import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { createOrganizationService, type OrganizationStore, type StoreError } from "./service";
import type { ItemKind } from "./tree";

// Feature: student-digital-notebook, Property 4: Case-sensitive sibling name uniqueness
// Validates: Requirements 2.10

const PARENT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PARENT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PARENTS = [PARENT_A, PARENT_B];

const UNIQUE_VIOLATION: StoreError = { code: "23505", message: "duplicate key" };

interface Item {
  id: string;
  kind: ItemKind;
  parentId: string | null;
  name: string;
}

/**
 * In-memory store that enforces the database rule: within one kind and one
 * parent, names must be byte-identical to collide (a plain unique index, no
 * case folding). Parents PARENT_A and PARENT_B exist for sections and pages.
 */
function makeUniqueStore() {
  const items = new Map<string, Item>();
  let counter = 0;
  const newId = () => {
    counter += 1;
    return `cccccccc-cccc-4ccc-8ccc-${String(counter).padStart(12, "0")}`;
  };
  const collides = (kind: ItemKind, parentId: string | null, name: string, exceptId?: string) =>
    [...items.values()].some(
      (i) =>
        i.id !== exceptId && i.kind === kind && i.parentId === parentId && i.name === name
    );

  const store: OrganizationStore = {
    async create(kind, name, parentId) {
      if (kind !== "notebook" && !PARENTS.includes(parentId ?? "")) {
        return { id: null, error: { code: "23503", message: "fk" } };
      }
      if (collides(kind, parentId, name)) return { id: null, error: UNIQUE_VIOLATION };
      const id = newId();
      items.set(id, { id, kind, parentId, name });
      return { id, error: null };
    },
    async rename(kind, id, name) {
      const item = items.get(id);
      if (!item || item.kind !== kind) return { updated: false, error: null };
      if (collides(kind, item.parentId, name, id)) return { updated: false, error: UNIQUE_VIOLATION };
      item.name = name;
      return { updated: true, error: null };
    },
    async remove() {
      return { deleted: false, error: null };
    },
    async movePage() {
      return { moved: false, error: null };
    },
    async listPages() {
      return { data: [], error: null };
    },
    async load() {
      return { data: null, error: { message: "unused" } };
    },
  };
  return { store, items };
}

const isDuplicateRejection = (result: { ok: boolean; error?: { code: string; field?: string } }) =>
  !result.ok && result.error?.code === "validation" && result.error.field === "name";

// Names drawn from a small pool so collisions are frequent, with case
// variants and surrounding whitespace (which the service trims).
const baseName = fc.constantFrom("Math", "math", "MATH", "mAth", "Bio", "bio", "a", "A");
const padding = fc.constantFrom("", " ", "  ", "\t");
const rawName = fc
  .tuple(padding, baseName, padding)
  .map(([left, name, right]) => `${left}${name}${right}`);

describe("Property 4: case-sensitive sibling name uniqueness", () => {
  it("a create is rejected iff a sibling has the identical trimmed name", async () => {
    const op = fc.record({
      kind: fc.constantFrom<"section" | "page">("section", "page"),
      parent: fc.constantFrom(...PARENTS),
      name: rawName,
    });

    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 30 }), async (ops) => {
        const { store } = makeUniqueStore();
        const service = createOrganizationService(store);
        const model = new Set<string>();

        for (const { kind, parent, name } of ops) {
          const trimmed = name.trim();
          const key = `${kind}|${parent}|${trimmed}`;
          const result = await service.create(kind, name, parent);
          if (model.has(key)) {
            expect(isDuplicateRejection(result)).toBe(true);
          } else {
            expect(result).toEqual({ ok: true, value: { id: expect.any(String), name: trimmed } });
            model.add(key);
          }
        }
      }),
      { numRuns: 100 }
    );
  });

  it("notebooks follow the same rule at the top level", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(rawName, { minLength: 1, maxLength: 20 }), async (names) => {
        const { store } = makeUniqueStore();
        const service = createOrganizationService(store);
        const seen = new Set<string>();
        for (const name of names) {
          const result = await service.createNotebook(name);
          const trimmed = name.trim();
          expect(result.ok).toBe(!seen.has(trimmed));
          if (!result.ok) expect(isDuplicateRejection(result)).toBe(true);
          seen.add(trimmed);
        }
      }),
      { numRuns: 100 }
    );
  });

  it("names differing only by letter case are all accepted as siblings", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc
          .string({ minLength: 1, maxLength: 20 })
          .filter((s) => s.trim() === s && s.toLowerCase() !== s.toUpperCase()),
        async (name) => {
          const { store } = makeUniqueStore();
          const service = createOrganizationService(store);
          const variants = [...new Set([name, name.toLowerCase(), name.toUpperCase()])];
          for (const variant of variants) {
            expect((await service.createSection(PARENT_A, variant)).ok).toBe(true);
          }
          // Every variant now exists, so each exact repeat is rejected.
          for (const variant of variants) {
            expect(isDuplicateRejection(await service.createSection(PARENT_A, variant))).toBe(true);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it("the same name under different parents is allowed", async () => {
    await fc.assert(
      fc.asyncProperty(rawName, async (name) => {
        const { store } = makeUniqueStore();
        const service = createOrganizationService(store);
        expect((await service.createPage(PARENT_A, name)).ok).toBe(true);
        expect((await service.createPage(PARENT_B, name)).ok).toBe(true);
        expect(isDuplicateRejection(await service.createPage(PARENT_A, name))).toBe(true);
        expect(isDuplicateRejection(await service.createPage(PARENT_B, name))).toBe(true);
      }),
      { numRuns: 100 }
    );
  });

  it("a rename is rejected iff another sibling has the identical trimmed name", async () => {
    const names = fc.array(rawName, { minLength: 2, maxLength: 8 });
    await fc.assert(
      fc.asyncProperty(names, rawName, fc.nat(), async (initial, target, pick) => {
        const { store, items } = makeUniqueStore();
        const service = createOrganizationService(store);

        const ids: string[] = [];
        for (const name of initial) {
          const created = await service.createSection(PARENT_A, name);
          if (created.ok) ids.push(created.value.id);
        }
        const id = ids[pick % ids.length];
        const trimmedTarget = target.trim();
        const siblingHasName = ids.some((other) => other !== id && items.get(other)!.name === trimmedTarget);

        const before = items.get(id)!.name;
        const result = await service.rename("section", id, target);
        if (siblingHasName) {
          expect(isDuplicateRejection(result)).toBe(true);
          expect(items.get(id)!.name).toBe(before);
        } else {
          // Includes renaming to its own current name.
          expect(result).toEqual({ ok: true, value: { id, name: trimmedTarget } });
          expect(items.get(id)!.name).toBe(trimmedTarget);
        }
      }),
      { numRuns: 100 }
    );
  });

  it("renaming a section to a case variant of a sibling is allowed", async () => {
    const { store } = makeUniqueStore();
    const service = createOrganizationService(store);
    await service.createSection(PARENT_A, "Math");
    const other = await service.createSection(PARENT_A, "Algebra");
    expect(other.ok).toBe(true);
    if (!other.ok) return;

    expect((await service.rename("section", other.value.id, "math")).ok).toBe(true);
    expect(isDuplicateRejection(await service.rename("section", other.value.id, " Math "))).toBe(true);
  });

  it("sections and pages with the same name do not collide (different item kinds)", async () => {
    const { store } = makeUniqueStore();
    const service = createOrganizationService(store);
    expect((await service.createSection(PARENT_A, "Notes")).ok).toBe(true);
    expect((await service.createPage(PARENT_A, "Notes")).ok).toBe(true);
  });
});
