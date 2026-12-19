import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  createTagService,
  isDuplicateTagName,
  type StoreError,
  type TagStore,
} from "./service";
import { TARGET_TYPES, type Tag, type TaggedItem, type TargetType } from "./types";

const ME = "student-me";
const OTHER = "student-other";

const ID_FOREIGN_TARGET = "99999999-9999-4999-8999-999999999999";
const ID_MISSING = "88888888-8888-4888-8888-888888888888";

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

interface Target {
  type: TargetType;
  id: string;
  owner: string;
  title: string;
}

interface StoredTag extends Tag {
  owner: string;
}

interface Association {
  tagId: string;
  type: TargetType;
  targetId: string;
  owner: string;
}

/**
 * A faithful in-memory store for the signed-in student (ME). Tags carry an
 * owner and a case-insensitive unique name per owner, targets carry an owner,
 * and associations are a unique set. Rows owned by OTHER are invisible, as
 * under Row Level Security. Associating a target ME does not own raises
 * 23503, like the check_target_owner trigger.
 *
 * `failWith` makes every call fail. `associationError` fails only
 * insertAssociation. `hideTagsFromList` makes listTags return nothing while
 * insertTag still enforces uniqueness.
 */
function makeStore(
  options: {
    failWith?: StoreError;
    associationError?: StoreError;
    hideTagsFromList?: boolean;
    targets?: Target[];
    tagNames?: string[];
  } = {}
) {
  const tags: StoredTag[] = [];
  const targets: Target[] = [...(options.targets ?? [])];
  const associations: Association[] = [];
  const calls: string[] = [];
  const failure = options.failWith ?? null;
  let counter = 0;

  function addTag(name: string, owner: string = ME): StoredTag {
    counter += 1;
    const tag: StoredTag = {
      id: uuid(1000 + counter),
      name,
      createdAt: `2026-01-01T00:00:${String(counter % 60).padStart(2, "0")}Z`,
      owner,
    };
    tags.push(tag);
    return tag;
  }

  function addTarget(target: Target): void {
    targets.push(target);
  }

  for (const name of options.tagNames ?? []) addTag(name);

  const publicTag = (tag: StoredTag): Tag => ({
    id: tag.id,
    name: tag.name,
    createdAt: tag.createdAt,
  });
  const myTag = (id: string) => tags.find((t) => t.id === id && t.owner === ME);
  const myTarget = (type: TargetType, id: string) =>
    targets.find((t) => t.type === type && t.id === id && t.owner === ME);

  const store: TagStore = {
    async listTags() {
      calls.push("listTags");
      if (failure) return { data: null, error: failure };
      if (options.hideTagsFromList) return { data: [], error: null };
      return { data: tags.filter((t) => t.owner === ME).map(publicTag), error: null };
    },
    async getTag(tagId) {
      calls.push(`getTag:${tagId}`);
      if (failure) return { tag: null, error: failure };
      const tag = myTag(tagId);
      return { tag: tag ? publicTag(tag) : null, error: null };
    },
    async insertTag(name) {
      calls.push(`insertTag:${name}`);
      if (failure) return { tag: null, error: failure };
      const lower = name.toLowerCase();
      if (tags.some((t) => t.owner === ME && t.name.toLowerCase() === lower)) {
        return { tag: null, error: { code: "23505", message: "duplicate key" } };
      }
      return { tag: publicTag(addTag(name)), error: null };
    },
    async insertAssociation(tagId, type, targetId) {
      calls.push(`insertAssociation:${tagId}:${type}:${targetId}`);
      if (failure) return { error: failure };
      if (options.associationError) return { error: options.associationError };
      if (!myTarget(type, targetId)) {
        return { error: { code: "23503", message: `${type} target not found` } };
      }
      if (!myTag(tagId)) return { error: { code: "23503", message: "tag fk" } };
      if (associations.some((a) => a.tagId === tagId && a.type === type && a.targetId === targetId)) {
        return { error: { code: "23505", message: "duplicate key" } };
      }
      associations.push({ tagId, type, targetId, owner: ME });
      return { error: null };
    },
    async deleteAssociation(tagId, type, targetId) {
      calls.push(`deleteAssociation:${tagId}:${type}:${targetId}`);
      if (failure) return { deleted: false, error: failure };
      const index = associations.findIndex(
        (a) => a.owner === ME && a.tagId === tagId && a.type === type && a.targetId === targetId
      );
      if (index < 0) return { deleted: false, error: null };
      associations.splice(index, 1);
      return { deleted: true, error: null };
    },
    async itemsForTag(tagId) {
      calls.push(`itemsForTag:${tagId}`);
      if (failure) return { data: null, error: failure };
      const items: TaggedItem[] = [];
      for (const a of associations) {
        if (a.owner !== ME || a.tagId !== tagId) continue;
        const target = myTarget(a.type, a.targetId);
        if (target) items.push({ type: a.type, id: a.targetId, title: target.title });
      }
      return { data: items, error: null };
    },
    async tagsForTarget(type, targetId) {
      calls.push(`tagsForTarget:${type}:${targetId}`);
      if (failure) return { data: null, error: failure };
      const found: Tag[] = [];
      for (const a of associations) {
        if (a.owner !== ME || a.type !== type || a.targetId !== targetId) continue;
        const tag = myTag(a.tagId);
        if (tag) found.push(publicTag(tag));
      }
      return { data: found, error: null };
    },
    async targetAccessible(type, targetId) {
      calls.push(`targetAccessible:${type}:${targetId}`);
      if (failure) return { accessible: false, error: failure };
      return { accessible: myTarget(type, targetId) !== undefined, error: null };
    },
  };

  return { store, tags, targets, associations, calls, addTag, addTarget };
}

function target(type: TargetType, n: number, title: string, owner: string = ME): Target {
  return { type, id: uuid(n), owner, title };
}

const typeArb = fc.constantFrom(...TARGET_TYPES);
const titleArb = fc.string({ minLength: 1, maxLength: 40 });

/** Names that are already valid and trimmed. */
const validNameArb = fc
  .string({ minLength: 1, maxLength: 60 })
  .map((s) => s.trim())
  .filter((s) => s.length >= 1 && s.length <= 50);

// Feature: student-digital-notebook, Property 9: Tag association symmetry and reversibility
// Validates: Requirements 7.1, 7.4, 7.6
describe("Property 9: Tag association symmetry and reversibility", () => {
  it("association is visible from both sides, reversible, and idempotent", async () => {
    await fc.assert(
      fc.asyncProperty(validNameArb, typeArb, titleArb, async (name, type, title) => {
        const item = target(type, 1, title);
        const { store, targets, associations } = makeStore({ targets: [item] });
        const service = createTagService(store);

        const created = await service.createTag(name);
        if (!created.ok) throw new Error("setup failed");
        const tag = created.value;
        const tagsBefore = await service.listTags();

        // associate: both directions see it (R7.1, R7.6)
        const first = await service.associate(tag.id, type, item.id);
        expect(first.ok).toBe(true);
        const content = await service.contentForTag(tag.id);
        expect(content).toEqual({ ok: true, value: [{ type, id: item.id, title }] });
        const tagsOfTarget = await service.tagsForTarget(type, item.id);
        expect(tagsOfTarget.ok && tagsOfTarget.value.map((t) => t.id)).toEqual([tag.id]);

        // associating twice leaves exactly one association
        const second = await service.associate(tag.id, type, item.id);
        expect(second.ok).toBe(true);
        expect(associations).toHaveLength(1);
        const again = await service.contentForTag(tag.id);
        expect(again.ok && again.value).toHaveLength(1);

        // remove: the association is gone; the tag and the target remain (R7.4)
        const removed = await service.removeAssociation(tag.id, type, item.id);
        expect(removed.ok).toBe(true);
        expect(associations).toHaveLength(0);
        expect(await service.contentForTag(tag.id)).toEqual({ ok: true, value: [] });
        const tagsAfterRemoval = await service.tagsForTarget(type, item.id);
        expect(tagsAfterRemoval).toEqual({ ok: true, value: [] });
        expect(await service.listTags()).toEqual(tagsBefore);
        expect(targets).toEqual([item]);
      })
    );
  });
});

// Feature: student-digital-notebook, Property 10: Tag name validity and case-insensitive uniqueness
// Validates: Requirements 7.3
describe("Property 10: Tag name validity and case-insensitive uniqueness", () => {
  const caseFlip = (s: string) =>
    s
      .split("")
      .map((c, i) => (i % 2 === 0 ? c.toUpperCase() : c.toLowerCase()))
      .join("");

  const scenarioArb = fc
    .uniqueArray(validNameArb, {
      maxLength: 8,
      selector: (name) => name.toLowerCase(),
    })
    .chain((existing) => {
      const arbitrary = fc.string({ maxLength: 70 });
      const lengths = fc.nat(70).map((n) => "x".repeat(n));
      const paddedLengths = fc
        .tuple(fc.nat(70), fc.constantFrom("", " ", "  ", "\t"))
        .map(([n, pad]) => `${pad}${"y".repeat(n)}${pad}`);
      const sources: fc.Arbitrary<string>[] = [arbitrary, lengths, paddedLengths];
      if (existing.length > 0) {
        sources.push(
          fc
            .tuple(
              fc.nat(existing.length - 1),
              fc.constantFrom("", " ", "  "),
              fc.boolean()
            )
            .map(([index, pad, flip]) => {
              const base = existing[index];
              return `${pad}${flip ? caseFlip(base) : base}${pad}`;
            })
        );
      }
      return fc.oneof(...sources).map((candidate) => ({ existing, candidate }));
    });

  it("rejects exactly bad lengths and case-insensitive duplicates; rejection changes nothing", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ existing, candidate }) => {
        const { store } = makeStore({ tagNames: existing });
        const service = createTagService(store);
        const before = await service.listTags();

        const trimmed = candidate.trim();
        const lengthOk = trimmed.length >= 1 && trimmed.length <= 50;
        const duplicate = isDuplicateTagName(existing, candidate);

        const result = await service.createTag(candidate);
        const after = await service.listTags();

        if (!lengthOk || duplicate) {
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.code).toBe("validation");
            expect(result.error.field).toBe("name");
          }
          expect(after).toEqual(before);
        } else {
          expect(result.ok).toBe(true);
          if (result.ok) expect(result.value.name).toBe(trimmed);
          expect(after.ok && after.value.map((t) => t.name)).toContain(trimmed);
          expect(after.ok && after.value).toHaveLength(existing.length + 1);
        }
      })
    );
  });
});

describe("isDuplicateTagName", () => {
  it("ignores case and surrounding spaces", () => {
    expect(isDuplicateTagName(["Math"], " math ")).toBe(true);
    expect(isDuplicateTagName(["Math"], "MATH")).toBe(true);
    expect(isDuplicateTagName(["Math"], "Maths")).toBe(false);
    expect(isDuplicateTagName([], "Math")).toBe(false);
  });
});

describe("createTag", () => {
  it("accepts 50 characters and rejects 51 (R7.3)", async () => {
    const { store } = makeStore();
    const service = createTagService(store);

    const fifty = await service.createTag("a".repeat(50));
    expect(fifty.ok).toBe(true);

    const fiftyOne = await service.createTag("b".repeat(51));
    expect(fiftyOne).toMatchObject({ ok: false, error: { code: "validation", field: "name" } });
    const list = await service.listTags();
    expect(list.ok && list.value).toHaveLength(1);
  });

  it("rejects empty and whitespace-only names", async () => {
    const { store, calls } = makeStore();
    const service = createTagService(store);
    for (const name of ["", "   ", "\t\n"]) {
      expect(await service.createTag(name)).toMatchObject({
        ok: false,
        error: { code: "validation", field: "name" },
      });
    }
    expect(calls).toEqual([]);
  });

  it("counts length after trimming and stores the trimmed value", async () => {
    const { store } = makeStore();
    const service = createTagService(store);
    const result = await service.createTag(`  ${"c".repeat(50)}  `);
    expect(result.ok && result.value.name).toBe("c".repeat(50));
  });

  it('treats "Math" and " math " as duplicates', async () => {
    const { store, tags } = makeStore();
    const service = createTagService(store);
    expect((await service.createTag("Math")).ok).toBe(true);

    const duplicate = await service.createTag(" math ");
    expect(duplicate).toMatchObject({
      ok: false,
      error: { code: "validation", field: "name" },
    });
    if (!duplicate.ok) expect(duplicate.error.message).toMatch(/already exists/i);
    expect(tags).toHaveLength(1);
  });

  it("allows the same name for different students", async () => {
    const { store, addTag } = makeStore();
    addTag("Math", OTHER);
    const result = await createTagService(store).createTag("Math");
    expect(result.ok).toBe(true);
  });

  it("maps a store unique violation to a duplicate-name error", async () => {
    const { store, tags } = makeStore({ tagNames: ["Math"], hideTagsFromList: true });
    const result = await createTagService(store).createTag("MATH");
    expect(result).toMatchObject({ ok: false, error: { code: "validation", field: "name" } });
    expect(tags).toHaveLength(1);
  });

  it("does not call insert when a duplicate is found by the pre-check", async () => {
    const { store, calls } = makeStore({ tagNames: ["Math"] });
    await createTagService(store).createTag("math");
    expect(calls.some((c) => c.startsWith("insertTag"))).toBe(false);
  });

  it("reports a store failure as service_unavailable", async () => {
    const { store } = makeStore({ failWith: { message: "boom" } });
    const result = await createTagService(store).createTag("Math");
    expect(result).toMatchObject({ ok: false, error: { code: "service_unavailable" } });
  });
});

describe("listTags (R7.9)", () => {
  it("returns an empty list for a student with no tags", async () => {
    const { store } = makeStore();
    expect(await createTagService(store).listTags()).toEqual({ ok: true, value: [] });
  });

  it("sorts by name ignoring case, then id, and hides other students' tags", async () => {
    const { store, addTag } = makeStore();
    addTag("banana");
    addTag("Apple");
    addTag("cherry");
    addTag("Hidden", OTHER);
    const result = await createTagService(store).listTags();
    expect(result.ok && result.value.map((t) => t.name)).toEqual(["Apple", "banana", "cherry"]);
  });

  it("reports a store failure as service_unavailable", async () => {
    const { store } = makeStore({ failWith: { code: "08006", message: "down" } });
    expect(await createTagService(store).listTags()).toMatchObject({
      ok: false,
      error: { code: "service_unavailable" },
    });
  });
});

describe("associate", () => {
  it("records the association for an owned target", async () => {
    const page = target("page", 1, "Notes");
    const { store, addTag, associations } = makeStore({ targets: [page] });
    const tag = addTag("Math");
    const result = await createTagService(store).associate(tag.id, "page", page.id);
    expect(result).toEqual({ ok: true, value: null });
    expect(associations).toHaveLength(1);
  });

  it("denies another student's target without recording anything", async () => {
    const foreign = { ...target("task", 2, "Secret", OTHER), id: ID_FOREIGN_TARGET };
    const { store, addTag, associations } = makeStore({ targets: [foreign] });
    const tag = addTag("Math");
    const result = await createTagService(store).associate(tag.id, "task", ID_FOREIGN_TARGET);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "not_authorized", message: "That item is not accessible.", field: "target" },
    });
    expect(associations).toHaveLength(0);
  });

  it("denies a missing target the same way", async () => {
    const { store, addTag, associations } = makeStore();
    const tag = addTag("Math");
    const result = await createTagService(store).associate(tag.id, "event", ID_MISSING);
    expect(result).toMatchObject({ ok: false, error: { code: "not_authorized", field: "target" } });
    expect(associations).toHaveLength(0);
  });

  it("maps insufficient privilege to not accessible", async () => {
    const { store, addTag } = makeStore({ associationError: { code: "42501", message: "denied" } });
    const tag = addTag("Math");
    const result = await createTagService(store).associate(tag.id, "page", ID_MISSING);
    expect(result).toMatchObject({ ok: false, error: { code: "not_authorized" } });
  });

  it("never calls the store for a malformed target id, tag id or type", async () => {
    const { store, addTag, calls } = makeStore();
    const tag = addTag("Math");
    const service = createTagService(store);

    expect(await service.associate(tag.id, "page", "not-a-uuid")).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
    expect(await service.associate("nope", "page", ID_MISSING)).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
    expect(
      await service.associate(tag.id, "goal" as unknown as TargetType, ID_MISSING)
    ).toMatchObject({ ok: false, error: { code: "not_authorized" } });
    expect(calls).toEqual([]);
  });

  it("reports an unknown tag as not_found", async () => {
    const page = target("page", 1, "Notes");
    const { store, associations } = makeStore({ targets: [page] });
    const result = await createTagService(store).associate(ID_MISSING, "page", page.id);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "not_found", message: "That tag was not found.", field: "tag" },
    });
    expect(associations).toHaveLength(0);
  });

  it("reports another student's tag as not_found", async () => {
    const page = target("page", 1, "Notes");
    const { store, addTag, associations } = makeStore({ targets: [page] });
    const foreignTag = addTag("Theirs", OTHER);
    const result = await createTagService(store).associate(foreignTag.id, "page", page.id);
    expect(result).toMatchObject({ ok: false, error: { code: "not_found", field: "tag" } });
    expect(associations).toHaveLength(0);
  });

  it("treats a repeated association as success", async () => {
    const task = target("task", 3, "Homework");
    const { store, addTag, associations } = makeStore({ targets: [task] });
    const tag = addTag("Math");
    const service = createTagService(store);
    expect((await service.associate(tag.id, "task", task.id)).ok).toBe(true);
    expect((await service.associate(tag.id, "task", task.id)).ok).toBe(true);
    expect(associations).toHaveLength(1);
  });

  it("reports a store failure as service_unavailable", async () => {
    const { store } = makeStore({ failWith: { message: "boom" } });
    const result = await createTagService(store).associate(uuid(1), "page", uuid(2));
    expect(result).toMatchObject({ ok: false, error: { code: "service_unavailable" } });
  });
});

describe("removeAssociation", () => {
  it("removes only the association", async () => {
    const page = target("page", 1, "Notes");
    const { store, addTag, associations, tags, targets } = makeStore({ targets: [page] });
    const tag = addTag("Math");
    const service = createTagService(store);
    await service.associate(tag.id, "page", page.id);

    const result = await service.removeAssociation(tag.id, "page", page.id);
    expect(result).toEqual({ ok: true, value: null });
    expect(associations).toHaveLength(0);
    expect(tags).toHaveLength(1);
    expect(targets).toHaveLength(1);
  });

  it("reports a missing association as not_found and changes nothing (R7.5)", async () => {
    const page = target("page", 1, "Notes");
    const other = target("page", 2, "Other");
    const { store, addTag, associations } = makeStore({ targets: [page, other] });
    const tag = addTag("Math");
    const service = createTagService(store);
    await service.associate(tag.id, "page", page.id);

    const result = await service.removeAssociation(tag.id, "page", other.id);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "not_found", message: "That tag is not attached to this item." },
    });
    expect(associations).toHaveLength(1);
  });

  it("reports malformed ids as not_found without calling the store", async () => {
    const { store, calls } = makeStore();
    const service = createTagService(store);
    expect(await service.removeAssociation("x", "page", ID_MISSING)).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(await service.removeAssociation(uuid(1), "page", "x")).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(
      await service.removeAssociation(uuid(1), "bogus" as unknown as TargetType, ID_MISSING)
    ).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(calls).toEqual([]);
  });

  it("reports a store failure as service_unavailable", async () => {
    const { store } = makeStore({ failWith: { message: "boom" } });
    const result = await createTagService(store).removeAssociation(uuid(1), "page", uuid(2));
    expect(result).toMatchObject({ ok: false, error: { code: "service_unavailable" } });
  });
});

describe("contentForTag", () => {
  it("returns an empty array for a visible tag with no content (R7.7)", async () => {
    const { store, addTag } = makeStore();
    const tag = addTag("Math");
    expect(await createTagService(store).contentForTag(tag.id)).toEqual({ ok: true, value: [] });
  });

  it("orders by type, then title ignoring case, then id", async () => {
    const items = [
      target("event", 1, "Exam"),
      target("task", 2, "zeta"),
      target("page", 3, "beta"),
      target("task", 4, "Alpha"),
      target("page", 5, "Alpha"),
      target("page", 6, "alpha"),
    ];
    const { store, addTag } = makeStore({ targets: items });
    const tag = addTag("Math");
    const service = createTagService(store);
    for (const item of [...items].reverse()) await service.associate(tag.id, item.type, item.id);

    const result = await service.contentForTag(tag.id);
    expect(result.ok && result.value.map((i) => `${i.type}:${i.title}:${i.id}`)).toEqual([
      `page:Alpha:${uuid(5)}`,
      `page:alpha:${uuid(6)}`,
      `page:beta:${uuid(3)}`,
      `task:Alpha:${uuid(4)}`,
      `task:zeta:${uuid(2)}`,
      `event:Exam:${uuid(1)}`,
    ]);
  });

  it("reports an unknown, foreign or malformed tag as not_found", async () => {
    const { store, addTag, calls } = makeStore();
    const foreign = addTag("Theirs", OTHER);
    const service = createTagService(store);

    for (const id of [ID_MISSING, foreign.id]) {
      expect(await service.contentForTag(id)).toMatchObject({
        ok: false,
        error: { code: "not_found", message: "That tag was not found.", field: "tag" },
      });
    }
    calls.length = 0;
    expect(await service.contentForTag("nope")).toMatchObject({
      ok: false,
      error: { code: "not_found", field: "tag" },
    });
    expect(calls).toEqual([]);
  });

  it("reports a store failure as service_unavailable", async () => {
    const { store } = makeStore({ failWith: { message: "boom" } });
    expect(await createTagService(store).contentForTag(uuid(1))).toMatchObject({
      ok: false,
      error: { code: "service_unavailable" },
    });
  });
});

describe("tagsForTarget", () => {
  it("returns tags sorted by name ignoring case", async () => {
    const page = target("page", 1, "Notes");
    const { store, addTag } = makeStore({ targets: [page] });
    const service = createTagService(store);
    for (const name of ["beta", "Alpha", "gamma"]) {
      await service.associate(addTag(name).id, "page", page.id);
    }
    const result = await service.tagsForTarget("page", page.id);
    expect(result.ok && result.value.map((t) => t.name)).toEqual(["Alpha", "beta", "gamma"]);
  });

  it("returns an empty array for an owned target with no tags", async () => {
    const task = target("task", 1, "Homework");
    const { store } = makeStore({ targets: [task] });
    expect(await createTagService(store).tagsForTarget("task", task.id)).toEqual({
      ok: true,
      value: [],
    });
  });

  it("denies other students', missing and malformed targets", async () => {
    const foreign = { ...target("event", 2, "Secret", OTHER), id: ID_FOREIGN_TARGET };
    const { store, calls } = makeStore({ targets: [foreign] });
    const service = createTagService(store);

    for (const id of [ID_FOREIGN_TARGET, ID_MISSING]) {
      expect(await service.tagsForTarget("event", id)).toMatchObject({
        ok: false,
        error: { code: "not_authorized" },
      });
    }
    calls.length = 0;
    expect(await service.tagsForTarget("event", "nope")).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
    expect(
      await service.tagsForTarget("goal" as unknown as TargetType, ID_MISSING)
    ).toMatchObject({ ok: false, error: { code: "not_authorized" } });
    expect(calls).toEqual([]);
  });

  it("reports a store failure as service_unavailable", async () => {
    const { store } = makeStore({ failWith: { message: "boom" } });
    expect(await createTagService(store).tagsForTarget("page", uuid(1))).toMatchObject({
      ok: false,
      error: { code: "service_unavailable" },
    });
  });
});
