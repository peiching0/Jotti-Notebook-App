import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { parseDoc } from "@/lib/core/doc";
import {
  MAX_TITLE_ATTEMPTS,
  createTemplateService,
  titleForAttempt,
  type StoreError,
  type StoredTemplate,
  type TemplateStore,
} from "./service";
import { TEMPLATE_NAMES, type Template } from "./types";

const ME = "student-me";
const OTHER = "student-other";

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

const SECTION_MINE = uuid(5001);
const SECTION_MINE_2 = uuid(5002);
const SECTION_FOREIGN = uuid(5003);
const SECTION_MISSING = uuid(5099);
const MISSING_TEMPLATE = uuid(9099);

// ---------------------------------------------------------------------------
// The real seed: the ten title lists copied from
// supabase/migrations/20261127000004_storage_and_templates.sql
// ---------------------------------------------------------------------------

const SEED_HEADINGS: Record<(typeof TEMPLATE_NAMES)[number], string[]> = {
  "Lecture Notes": [
    "Course and Date",
    "Key Concepts",
    "Detailed Notes",
    "Examples",
    "Questions",
    "Summary",
  ],
  "Chapter Summaries": [
    "Chapter Title",
    "Main Ideas",
    "Key Terms",
    "Summary",
    "Review Questions",
  ],
  "Reading Notes": ["Source", "Main Argument", "Key Quotes", "My Reactions", "Questions"],
  "Research Notes": ["Research Question", "Sources", "Findings", "Analysis", "Next Steps"],
  "Assignment Notes": [
    "Assignment Overview",
    "Requirements",
    "Due Date",
    "Plan",
    "Progress",
    "Resources",
  ],
  "Group Project Notes": [
    "Project Goal",
    "Team Members",
    "Responsibilities",
    "Timeline",
    "Meeting Notes",
    "Open Issues",
  ],
  "Meeting Notes": ["Date and Attendees", "Agenda", "Discussion", "Decisions", "Action Items"],
  "Revision Notes": [
    "Topic",
    "Key Points",
    "Formulas and Definitions",
    "Common Mistakes",
    "Practice Questions",
  ],
  "Exam Preparation Notes": [
    "Exam Details",
    "Topics to Cover",
    "Study Schedule",
    "Key Formulas and Facts",
    "Practice Questions",
    "Weak Areas",
  ],
  "AI Reading Analysis": [
    "Reading",
    "AI Summary",
    "Key Themes",
    "Critical Questions",
    "My Takeaways",
  ],
};

/**
 * Mirrors the migration's `_template_doc`: for each title, a level-2 heading
 * followed by an empty paragraph, in title order.
 */
function templateDoc(headings: readonly string[]): unknown {
  return {
    type: "doc",
    content: headings.flatMap((title) => [
      {
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: title }],
      },
      { type: "paragraph" },
    ]),
  };
}

interface FakeTemplate extends StoredTemplate {
  sortOrder: number;
}

const SEED_TEMPLATES: FakeTemplate[] = TEMPLATE_NAMES.map((name, index) => ({
  id: uuid(100 + index),
  name,
  sortOrder: index + 1,
  structureDoc: templateDoc(SEED_HEADINGS[name]),
}));

// ---------------------------------------------------------------------------
// Fake store
// ---------------------------------------------------------------------------

interface StoredPage {
  id: string;
  sectionId: string;
  title: string;
  contentDoc: unknown;
}

/**
 * A faithful in-memory store for the signed-in student (ME). Sections carry
 * an owner. Inserting into a missing section raises 23503 (owner trigger),
 * into a section ME cannot edit raises 42501 (RLS with-check), and a second
 * page with the same title in a section raises 23505.
 *
 * `failWith` makes every call fail. `insertError` fails only insertPage.
 */
function makeStore(
  options: {
    templates?: FakeTemplate[];
    failWith?: StoreError;
    insertError?: StoreError;
    existingTitles?: Record<string, string[]>;
  } = {}
) {
  const templates = options.templates ?? SEED_TEMPLATES;
  const sections = new Map<string, string>([
    [SECTION_MINE, ME],
    [SECTION_MINE_2, ME],
    [SECTION_FOREIGN, OTHER],
  ]);
  const pages: StoredPage[] = [];
  const calls = { getTemplate: 0, insertPage: 0 };
  let counter = 0;

  for (const [sectionId, titles] of Object.entries(options.existingTitles ?? {})) {
    for (const title of titles) {
      counter += 1;
      pages.push({ id: uuid(7000 + counter), sectionId, title, contentDoc: null });
    }
  }

  const failure = options.failWith ?? null;

  const store: TemplateStore = {
    async listTemplates() {
      if (failure) return { data: null, error: failure };
      const data: Template[] = templates.map((t) => ({
        id: t.id,
        name: t.name,
        sortOrder: t.sortOrder,
      }));
      // Shuffle-ish: the service must not rely on store order.
      return { data: data.reverse(), error: null };
    },

    async getTemplate(templateId) {
      calls.getTemplate += 1;
      if (failure) return { template: null, error: failure };
      const found = templates.find((t) => t.id === templateId);
      return {
        template: found
          ? { id: found.id, name: found.name, structureDoc: structuredClone(found.structureDoc) }
          : null,
        error: null,
      };
    },

    async insertPage({ sectionId, title, contentDoc }) {
      calls.insertPage += 1;
      if (failure) return { page: null, error: failure };
      if (options.insertError) return { page: null, error: options.insertError };

      const owner = sections.get(sectionId);
      if (owner === undefined) {
        return { page: null, error: { code: "23503", message: "section does not exist" } };
      }
      if (owner !== ME) {
        return { page: null, error: { code: "42501", message: "row-level security" } };
      }
      if (pages.some((p) => p.sectionId === sectionId && p.title === title)) {
        return { page: null, error: { code: "23505", message: "duplicate title" } };
      }
      counter += 1;
      const page: StoredPage = {
        id: uuid(7000 + counter),
        sectionId,
        title,
        contentDoc: structuredClone(contentDoc),
      };
      pages.push(page);
      return { page: { id: page.id }, error: null };
    },
  };

  return { store, pages, calls };
}

// ---------------------------------------------------------------------------
// Real seed fidelity (no database)
// ---------------------------------------------------------------------------

describe("seeded template structures", () => {
  it("has the same ten names, in order, as the migration", () => {
    expect(Object.keys(SEED_HEADINGS)).toEqual([...TEMPLATE_NAMES]);
  });

  it.each(TEMPLATE_NAMES.map((name) => [name] as const))(
    "%s: parseDoc is the identity on the seeded structure",
    (name) => {
      const seeded = templateDoc(SEED_HEADINGS[name]);
      const parsed = parseDoc(seeded);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(parsed.value).toEqual(seeded);
    }
  );
});

// Feature: student-digital-notebook, Property 28: Template instantiation fidelity
// Validates: Requirements 16.2, 16.3
describe("Property 28: Template instantiation fidelity", () => {
  it("stores exactly the template's structure in the chosen section, whatever the title handling", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...SEED_TEMPLATES),
        fc.constantFrom(SECTION_MINE, SECTION_MINE_2),
        fc.integer({ min: 0, max: 6 }),
        async (template, sectionId, clashes) => {
          // Pre-existing pages force the "(2)", "(3)", ... title handling.
          const existing = Array.from({ length: clashes }, (_, i) =>
            titleForAttempt(template.name, i + 1)
          );
          const { store, pages } = makeStore({ existingTitles: { [sectionId]: existing } });

          const result = await createTemplateService(store).createFromTemplate(
            template.id,
            sectionId
          );

          expect(result.ok).toBe(true);
          if (!result.ok) return;
          const created = pages.find((p) => p.id === result.value.id);
          expect(created).toBeDefined();
          expect(created?.sectionId).toBe(sectionId);
          expect(result.value.sectionId).toBe(sectionId);
          expect(created?.title).toBe(titleForAttempt(template.name, clashes + 1));
          expect(created?.contentDoc).toEqual(template.structureDoc);
          expect(pages.length).toBe(clashes + 1);
        }
      )
    );
  });
});

// ---------------------------------------------------------------------------
// Examples
// ---------------------------------------------------------------------------

describe("listTemplates (R16.1)", () => {
  it("returns exactly the ten fixed templates, in order", async () => {
    const { store } = makeStore();
    const result = await createTemplateService(store).listTemplates();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((t) => t.name)).toEqual([...TEMPLATE_NAMES]);
    expect(result.value.map((t) => t.sortOrder)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("does not ship structure documents to the list", async () => {
    const { store } = makeStore();
    const result = await createTemplateService(store).listTemplates();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const template of result.value) {
      expect(Object.keys(template).sort()).toEqual(["id", "name", "sortOrder"]);
    }
  });

  it("reports service_unavailable when the store fails", async () => {
    const { store } = makeStore({ failWith: { message: "boom" } });
    const result = await createTemplateService(store).listTemplates();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("service_unavailable");
  });
});

describe("createFromTemplate", () => {
  const template = SEED_TEMPLATES[0];

  it("creates a page titled with the template name (R16.2)", async () => {
    const { store, pages } = makeStore();
    const result = await createTemplateService(store).createFromTemplate(
      template.id,
      SECTION_MINE
    );
    expect(result).toEqual({
      ok: true,
      value: { id: pages[0]?.id, title: "Lecture Notes", sectionId: SECTION_MINE },
    });
    expect(pages).toHaveLength(1);
  });

  it("unknown template -> not_found and nothing inserted (R16.4)", async () => {
    const { store, pages, calls } = makeStore();
    const result = await createTemplateService(store).createFromTemplate(
      MISSING_TEMPLATE,
      SECTION_MINE
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("not_found");
      expect(result.error.message).toBe("That template was not found.");
      expect(result.error.field).toBe("template");
    }
    expect(pages).toHaveLength(0);
    expect(calls.insertPage).toBe(0);
  });

  it("malformed template id -> not_found without calling the store", async () => {
    const { store, calls } = makeStore();
    const result = await createTemplateService(store).createFromTemplate(
      "not-a-uuid",
      SECTION_MINE
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_found");
    expect(calls.getTemplate).toBe(0);
    expect(calls.insertPage).toBe(0);
  });

  it("malformed section id -> not_authorized without calling the store", async () => {
    const { store, calls } = makeStore();
    const result = await createTemplateService(store).createFromTemplate(template.id, "nope");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("not_authorized");
      expect(result.error.message).toBe("That section is not accessible.");
      expect(result.error.field).toBe("section");
    }
    expect(calls.getTemplate).toBe(0);
    expect(calls.insertPage).toBe(0);
  });

  it.each([
    ["missing", SECTION_MISSING],
    ["owned by someone else", SECTION_FOREIGN],
  ])("section %s -> not_authorized and no page (R16.5)", async (_label, sectionId) => {
    const { store, pages } = makeStore();
    const result = await createTemplateService(store).createFromTemplate(template.id, sectionId);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("not_authorized");
      expect(result.error.field).toBe("section");
    }
    expect(pages).toHaveLength(0);
  });

  it("checks the template before the section", async () => {
    const { store } = makeStore();
    const result = await createTemplateService(store).createFromTemplate(
      MISSING_TEMPLATE,
      SECTION_FOREIGN
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_found");
  });

  it("a duplicate title gets a numeric suffix", async () => {
    const { store, pages } = makeStore({
      existingTitles: { [SECTION_MINE]: ["Lecture Notes"] },
    });
    const result = await createTemplateService(store).createFromTemplate(
      template.id,
      SECTION_MINE
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.title).toBe("Lecture Notes (2)");
    expect(pages.map((p) => p.title)).toEqual(["Lecture Notes", "Lecture Notes (2)"]);
  });

  it("the same title in another section does not clash", async () => {
    const { store } = makeStore({ existingTitles: { [SECTION_MINE_2]: ["Lecture Notes"] } });
    const result = await createTemplateService(store).createFromTemplate(
      template.id,
      SECTION_MINE
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.title).toBe("Lecture Notes");
  });

  it("gives up with a validation error after 20 title attempts", async () => {
    const taken = Array.from({ length: MAX_TITLE_ATTEMPTS }, (_, i) =>
      titleForAttempt("Lecture Notes", i + 1)
    );
    const { store, pages } = makeStore({ existingTitles: { [SECTION_MINE]: taken } });
    const result = await createTemplateService(store).createFromTemplate(
      template.id,
      SECTION_MINE
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("validation");
      expect(result.error.message).toBe("Could not name the new page.");
    }
    expect(pages).toHaveLength(MAX_TITLE_ATTEMPTS);
  });

  it("keeps long titles within 100 characters", () => {
    const name = "x".repeat(100);
    for (let attempt = 1; attempt <= MAX_TITLE_ATTEMPTS; attempt += 1) {
      expect(titleForAttempt(name, attempt).length).toBeLessThanOrEqual(100);
    }
    expect(titleForAttempt(name, 2).endsWith(" (2)")).toBe(true);
  });

  it("store failure -> service_unavailable and nothing inserted", async () => {
    const { store, pages } = makeStore({ failWith: { code: "08006", message: "down" } });
    const result = await createTemplateService(store).createFromTemplate(
      template.id,
      SECTION_MINE
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("service_unavailable");
    expect(pages).toHaveLength(0);
  });

  it("insert failure with an unexpected code -> service_unavailable", async () => {
    const { store } = makeStore({ insertError: { code: "XX000", message: "internal" } });
    const result = await createTemplateService(store).createFromTemplate(
      template.id,
      SECTION_MINE
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("service_unavailable");
  });

  it("a corrupt stored structure -> service_unavailable and nothing inserted", async () => {
    const corrupt: FakeTemplate = {
      id: uuid(300),
      name: "Broken",
      sortOrder: 1,
      structureDoc: { type: "not-a-doc" },
    };
    const { store, pages } = makeStore({ templates: [corrupt] });
    const result = await createTemplateService(store).createFromTemplate(
      corrupt.id,
      SECTION_MINE
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("service_unavailable");
    expect(pages).toHaveLength(0);
  });
});
