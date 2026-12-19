import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { type DocNode, visibleText } from "@/lib/core/doc";
import { type Result, ok, err } from "@/lib/core/result";
import type {
  ExportFormat,
  ExportItemType,
  ImportFileInput,
  ImportedPage,
  PdfPart,
} from "@/lib/export/types";
import {
  MAX_TITLE_ATTEMPTS,
  MARKDOWN_CONTENT_TYPE,
  PDF_CONTENT_TYPE,
  createExportService,
  exportFilename,
  uniqueTitle,
  type ExportDeps,
  type ExportStore,
  type ExportTree,
  type StoreError,
} from "./service";

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

const NOTEBOOK = uuid(1);
const SECTION = uuid(2);
const SECTION_B = uuid(3);
const PAGE = uuid(4);
const FOREIGN_PAGE = uuid(5);
const MISSING = uuid(99);

const NOT_OWNER = "You are not the owner of this item.";
const SECTION_NOT_ACCESSIBLE = "That section is not accessible.";

function doc(text: string): DocNode {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}

const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

interface FakeStoreOptions {
  owned?: string[]; // `${type}:${id}`
  trees?: Record<string, ExportTree>; // keyed `${type}:${id}`
  editableSections?: string[];
  /** Titles that already exist in the target section. */
  existingTitles?: string[];
  /** Scripted insert outcome by 0-based call index; default inserts normally. */
  insertOutcome?: (index: number, title: string) => StoreError | null;
  ownsError?: StoreError;
  loadError?: StoreError;
}

function makeStore(options: FakeStoreOptions = {}) {
  const calls: string[] = [];
  const inserted: { id: string; title: string; contentDoc: unknown }[] = [];
  const deleted: string[][] = [];
  const titles = new Set(options.existingTitles ?? []);
  let insertCalls = 0;

  const store: ExportStore = {
    async ownsItem(itemType, itemId) {
      calls.push(`ownsItem:${itemType}`);
      if (options.ownsError) return { owns: false, error: options.ownsError };
      return { owns: (options.owned ?? []).includes(`${itemType}:${itemId}`), error: null };
    },
    async loadExportTree(itemType, itemId) {
      calls.push(`loadExportTree:${itemType}`);
      if (options.loadError) return { tree: null, error: options.loadError };
      return { tree: options.trees?.[`${itemType}:${itemId}`] ?? null, error: null };
    },
    async sectionEditable(sectionId) {
      calls.push("sectionEditable");
      return { editable: (options.editableSections ?? []).includes(sectionId), error: null };
    },
    async insertPage({ title, contentDoc }) {
      calls.push("insertPage");
      const index = insertCalls;
      insertCalls += 1;
      const scripted = options.insertOutcome?.(index, title) ?? null;
      if (scripted) return { id: null, error: scripted };
      if (titles.has(title)) return { id: null, error: { code: "23505", message: "duplicate" } };
      titles.add(title);
      const id = uuid(1000 + inserted.length);
      inserted.push({ id, title, contentDoc });
      return { id, error: null };
    },
    async deletePages(ids) {
      calls.push("deletePages");
      deleted.push(ids);
      return { error: null };
    },
  };
  return { store, calls, inserted, deleted };
}

interface FakeDepsOptions {
  parse?: (file: ImportFileInput) => Result<ImportedPage[]>;
  renderFails?: boolean;
}

function makeDeps(options: FakeDepsOptions = {}) {
  const pdfCalls: { parts: PdfPart[]; title: string | undefined }[] = [];
  const parseCalls: ImportFileInput[] = [];
  let markdownCalls = 0;

  const deps: ExportDeps = {
    docToMarkdown: (d) => visibleText(d),
    pageToMarkdown: (title, d, level) => {
      markdownCalls += 1;
      return `${"#".repeat(level)} ${title}\n\n${visibleText(d)}`;
    },
    renderPdf: async (parts, opts) => {
      pdfCalls.push({ parts, title: opts?.title });
      if (options.renderFails) throw new Error("renderer exploded");
      return PDF_BYTES;
    },
    parseImport: (file) => {
      parseCalls.push(file);
      return options.parse ? options.parse(file) : ok([]);
    },
  };
  return { deps, pdfCalls, parseCalls, markdownCalls: () => markdownCalls };
}

const file: ImportFileInput = {
  name: "notes.md",
  type: "text/markdown",
  bytes: new Uint8Array([35, 32, 65]),
};

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

// ---------------------------------------------------------------------------
// Trees
// ---------------------------------------------------------------------------

const pageTree: ExportTree = {
  kind: "page",
  title: "Cell Biology",
  pages: [{ title: "Cell Biology", content: doc("Mitochondria") }],
};

const sectionTree: ExportTree = {
  kind: "section",
  title: "Biology",
  pages: [
    { title: "Cells", content: doc("cell text") },
    { title: "Genes", content: doc("gene text") },
  ],
};

const notebookTree: ExportTree = {
  kind: "notebook",
  title: "Science",
  sections: [
    { title: "Biology", pages: [{ title: "Cells", content: doc("cell text") }] },
    {
      title: "Chemistry",
      pages: [
        { title: "Atoms", content: doc("atom text") },
        { title: "Bonds", content: doc("bond text") },
      ],
    },
  ],
};

function ownerOf(itemType: ExportItemType, itemId: string, tree: ExportTree) {
  return makeStore({ owned: [`${itemType}:${itemId}`], trees: { [`${itemType}:${itemId}`]: tree } });
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe("exportFilename", () => {
  it("adds the format extension", () => {
    expect(exportFilename("Cell Biology", "md")).toBe("Cell Biology.md");
    expect(exportFilename("Cell Biology", "pdf")).toBe("Cell Biology.pdf");
  });

  it("strips an existing extension-like tail", () => {
    expect(exportFilename("notes.md", "pdf")).toBe("notes.pdf");
    expect(exportFilename("report.final.txt", "md")).toBe("report.final.md");
  });

  it("keeps a numeric tail that is not an extension", () => {
    expect(exportFilename("Chapter 1.5", "md")).toBe("Chapter 1.5.md");
  });

  it("removes path separators and forbidden characters", () => {
    expect(exportFilename("a/b\\c: d?", "md")).toBe("c d.md");
    expect(exportFilename("What?*", "pdf")).toBe("What.pdf");
  });

  it("falls back to export when nothing usable is left", () => {
    expect(exportFilename("", "md")).toBe("export.md");
    expect(exportFilename("   ", "pdf")).toBe("export.pdf");
    expect(exportFilename("???", "md")).toBe("export.md");
    expect(exportFilename("...", "md")).toBe("export.md");
    expect(exportFilename(".md", "pdf")).toBe("export.pdf");
  });

  it("keeps a title that really is 'file'", () => {
    expect(exportFilename("file", "md")).toBe("file.md");
  });

  it("always ends with the requested extension and has no path characters", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 120 }), fc.constantFrom<ExportFormat>("md", "pdf"), (title, format) => {
        const name = exportFilename(title, format);
        expect(name.endsWith(`.${format}`)).toBe(true);
        expect(name.length).toBeGreaterThan(format.length + 1);
        expect(/[\\/<>:"|?*\u0000-\u001f]/.test(name)).toBe(false);
      })
    );
  });
});

describe("uniqueTitle", () => {
  it("returns the base when it is free", () => {
    expect(uniqueTitle("Notes", new Set())).toBe("Notes");
    expect(uniqueTitle("Notes", new Set(["Other"]))).toBe("Notes");
  });

  it("adds the first free number", () => {
    expect(uniqueTitle("Notes", new Set(["Notes"]))).toBe("Notes (2)");
    expect(uniqueTitle("Notes", new Set(["Notes", "Notes (2)", "Notes (3)"]))).toBe("Notes (4)");
  });

  it("is case sensitive", () => {
    expect(uniqueTitle("notes", new Set(["Notes"]))).toBe("notes");
  });

  it("shortens a 100 character base to stay within 100", () => {
    const base = "x".repeat(100);
    const title = uniqueTitle(base, new Set([base]));
    expect(title.length).toBeLessThanOrEqual(100);
    expect(title.endsWith(" (2)")).toBe(true);
    expect(title).not.toBe(base);
  });

  it("never returns a taken title and stays within 100 characters", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 100 }),
        fc.array(fc.string({ maxLength: 100 }), { maxLength: 10 }),
        (base, others) => {
          const taken = new Set([base, ...others]);
          const title = uniqueTitle(base, taken);
          expect(taken.has(title)).toBe(false);
          expect(title.length).toBeLessThanOrEqual(100);
        }
      )
    );
  });
});

// ---------------------------------------------------------------------------
// exportItem
// ---------------------------------------------------------------------------

describe("exportItem: ownership (R11.4)", () => {
  it("rejects a malformed id without touching the store", async () => {
    const { store, calls } = makeStore();
    const { deps, pdfCalls } = makeDeps();
    const result = await createExportService(store, deps).exportItem("page", "not-a-uuid", "pdf");
    expect(result).toEqual(err("not_authorized", NOT_OWNER));
    expect(calls).toEqual([]);
    expect(pdfCalls).toHaveLength(0);
  });

  it("rejects a non-owner, a missing item and a malformed id with identical errors", async () => {
    const { deps } = makeDeps();
    const foreign = makeStore({ owned: [], trees: { [`page:${FOREIGN_PAGE}`]: pageTree } });
    const a = await createExportService(foreign.store, deps).exportItem("page", FOREIGN_PAGE, "md");
    const b = await createExportService(makeStore().store, deps).exportItem("page", MISSING, "md");
    const c = await createExportService(makeStore().store, deps).exportItem("page", "x", "md");
    expect(a).toEqual(err("not_authorized", NOT_OWNER));
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  it("reads nothing but ownership and calls no renderer for a non-owner", async () => {
    for (const format of ["md", "pdf"] as const) {
      for (const itemType of ["notebook", "section", "page"] as const) {
        const { store, calls } = makeStore({
          owned: [],
          trees: { [`${itemType}:${FOREIGN_PAGE}`]: pageTree },
        });
        const { deps, pdfCalls, markdownCalls } = makeDeps();
        const result = await createExportService(store, deps).exportItem(itemType, FOREIGN_PAGE, format);
        expect(result.ok).toBe(false);
        expect(calls).toEqual([`ownsItem:${itemType}`]);
        expect(pdfCalls).toHaveLength(0);
        expect(markdownCalls()).toBe(0);
      }
    }
  });

  it("rejects an unknown item type or format as validation without store calls", async () => {
    const { store, calls } = makeStore();
    const { deps } = makeDeps();
    const service = createExportService(store, deps);
    const badType = await service.exportItem("folder" as unknown as ExportItemType, PAGE, "md");
    const badFormat = await service.exportItem("page", PAGE, "docx" as unknown as ExportFormat);
    expect(badType.ok).toBe(false);
    expect(!badType.ok && badType.error.code).toBe("validation");
    expect(!badFormat.ok && badFormat.error.code).toBe("validation");
    expect(calls).toEqual([]);
  });

  it("reports store failures as service_unavailable", async () => {
    const { deps } = makeDeps();
    const failOwns = makeStore({ ownsError: { message: "boom" } });
    const a = await createExportService(failOwns.store, deps).exportItem("page", PAGE, "md");
    expect(!a.ok && a.error.code).toBe("service_unavailable");

    const failLoad = makeStore({ owned: [`page:${PAGE}`], loadError: { message: "boom" } });
    const b = await createExportService(failLoad.store, deps).exportItem("page", PAGE, "md");
    expect(!b.ok && b.error.code).toBe("service_unavailable");
  });

  it("treats a vanished item like a non-owner", async () => {
    const { store } = makeStore({ owned: [`page:${PAGE}`], trees: {} });
    const { deps } = makeDeps();
    const result = await createExportService(store, deps).exportItem("page", PAGE, "md");
    expect(result).toEqual(err("not_authorized", NOT_OWNER));
  });
});

describe("exportItem: Markdown (R11.2)", () => {
  it("exports a page with a level 1 heading", async () => {
    const { store } = ownerOf("page", PAGE, pageTree);
    const { deps } = makeDeps();
    const result = await createExportService(store, deps).exportItem("page", PAGE, "md");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.filename).toBe("Cell Biology.md");
    expect(result.value.contentType).toBe(MARKDOWN_CONTENT_TYPE);
    expect(text(result.value.bytes)).toBe("# Cell Biology\n\nMitochondria\n");
  });

  it("exports a section: section heading, pages at level 2, in order", async () => {
    const { store } = ownerOf("section", SECTION, sectionTree);
    const { deps } = makeDeps();
    const result = await createExportService(store, deps).exportItem("section", SECTION, "md");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.filename).toBe("Biology.md");
    expect(text(result.value.bytes)).toBe(
      "# Biology\n\n## Cells\n\ncell text\n\n## Genes\n\ngene text\n"
    );
  });

  it("exports a notebook: sections at level 2, pages at level 3, in order", async () => {
    const { store } = ownerOf("notebook", NOTEBOOK, notebookTree);
    const { deps } = makeDeps();
    const result = await createExportService(store, deps).exportItem("notebook", NOTEBOOK, "md");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.filename).toBe("Science.md");
    expect(text(result.value.bytes)).toBe(
      [
        "# Science",
        "## Biology",
        "### Cells\n\ncell text",
        "## Chemistry",
        "### Atoms\n\natom text",
        "### Bonds\n\nbond text",
      ].join("\n\n") + "\n"
    );
  });

  it("exports a stored document that cannot be parsed as an empty page", async () => {
    const tree: ExportTree = {
      kind: "section",
      title: "Mixed",
      pages: [
        { title: "Broken", content: { type: "nonsense", content: 42 } },
        { title: "Fine", content: doc("kept") },
      ],
    };
    const { store } = ownerOf("section", SECTION, tree);
    const { deps } = makeDeps();
    const result = await createExportService(store, deps).exportItem("section", SECTION, "md");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(text(result.value.bytes)).toBe("# Mixed\n\n## Broken\n\n## Fine\n\nkept\n");
  });

  it("reports a failing renderer as service_unavailable", async () => {
    const { store } = ownerOf("page", PAGE, pageTree);
    const { deps } = makeDeps();
    deps.pageToMarkdown = () => {
      throw new Error("bad");
    };
    const result = await createExportService(store, deps).exportItem("page", PAGE, "md");
    expect(result).toEqual(
      err("service_unavailable", "The export could not be created. Please try again.")
    );
  });
});

describe("exportItem: PDF (R11.1)", () => {
  it("exports a page: level 1 heading then the body", async () => {
    const { store } = ownerOf("page", PAGE, pageTree);
    const { deps, pdfCalls } = makeDeps();
    const result = await createExportService(store, deps).exportItem("page", PAGE, "pdf");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.filename).toBe("Cell Biology.pdf");
    expect(result.value.contentType).toBe(PDF_CONTENT_TYPE);
    expect(result.value.bytes).toEqual(PDF_BYTES);
    expect(pdfCalls).toHaveLength(1);
    expect(pdfCalls[0]?.title).toBe("Cell Biology");
    expect(pdfCalls[0]?.parts).toEqual([
      { kind: "heading", level: 1, text: "Cell Biology" },
      { kind: "doc", doc: doc("Mitochondria") },
    ]);
  });

  it("exports a section: level 1 section, level 2 pages", async () => {
    const { store } = ownerOf("section", SECTION, sectionTree);
    const { deps, pdfCalls } = makeDeps();
    const result = await createExportService(store, deps).exportItem("section", SECTION, "pdf");
    expect(result.ok).toBe(true);
    expect(pdfCalls[0]?.parts).toEqual([
      { kind: "heading", level: 1, text: "Biology" },
      { kind: "heading", level: 2, text: "Cells" },
      { kind: "doc", doc: doc("cell text") },
      { kind: "heading", level: 2, text: "Genes" },
      { kind: "doc", doc: doc("gene text") },
    ]);
  });

  it("exports a notebook: levels 1, 2 and 3 in order", async () => {
    const { store } = ownerOf("notebook", NOTEBOOK, notebookTree);
    const { deps, pdfCalls } = makeDeps();
    const result = await createExportService(store, deps).exportItem("notebook", NOTEBOOK, "pdf");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.filename).toBe("Science.pdf");
    const parts = pdfCalls[0]?.parts ?? [];
    const headings = parts.flatMap((part) =>
      part.kind === "heading" ? [`${part.level}:${part.text}`] : []
    );
    expect(headings).toEqual(["1:Science", "2:Biology", "3:Cells", "2:Chemistry", "3:Atoms", "3:Bonds"]);
    expect(parts.filter((part) => part.kind === "doc")).toHaveLength(3);
    // Every page body directly follows its heading.
    parts.forEach((part, i) => {
      if (part.kind === "heading" && part.level === 3) expect(parts[i + 1]?.kind).toBe("doc");
    });
  });

  it("exports unparseable stored content as an empty document", async () => {
    const tree: ExportTree = {
      kind: "page",
      title: "Broken",
      pages: [{ title: "Broken", content: "{ not json" }],
    };
    const { store } = ownerOf("page", PAGE, tree);
    const { deps, pdfCalls } = makeDeps();
    const result = await createExportService(store, deps).exportItem("page", PAGE, "pdf");
    expect(result.ok).toBe(true);
    expect(pdfCalls[0]?.parts).toEqual([
      { kind: "heading", level: 1, text: "Broken" },
      { kind: "doc", doc: { type: "doc", content: [] } },
    ]);
  });

  it("reports a renderer failure as service_unavailable", async () => {
    const { store } = ownerOf("page", PAGE, pageTree);
    const { deps } = makeDeps({ renderFails: true });
    const result = await createExportService(store, deps).exportItem("page", PAGE, "pdf");
    expect(result).toEqual(
      err("service_unavailable", "The export could not be created. Please try again.")
    );
  });
});

// ---------------------------------------------------------------------------
// importFile
// ---------------------------------------------------------------------------

function pages(...titles: string[]): ImportedPage[] {
  return titles.map((title) => ({ title, doc: doc(`body of ${title}`) }));
}

describe("importFile: target section (R11.9)", () => {
  it("rejects a malformed section id before parsing or inserting", async () => {
    const { store, calls } = makeStore();
    const { deps, parseCalls } = makeDeps({ parse: () => ok(pages("A")) });
    const result = await createExportService(store, deps).importFile("nope", file);
    expect(result).toEqual(err("not_authorized", SECTION_NOT_ACCESSIBLE, "section"));
    expect(calls).toEqual([]);
    expect(parseCalls).toHaveLength(0);
  });

  it("rejects a missing or foreign section before the file is parsed", async () => {
    const { store, calls, inserted } = makeStore({ editableSections: [SECTION_B] });
    const { deps, parseCalls } = makeDeps({ parse: () => ok(pages("A")) });
    const result = await createExportService(store, deps).importFile(SECTION, file);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.code).toBe("not_authorized");
    expect(!result.ok && result.error.message).toBe(SECTION_NOT_ACCESSIBLE);
    expect(parseCalls).toHaveLength(0);
    expect(inserted).toHaveLength(0);
    expect(calls).toEqual(["sectionEditable"]);
  });

  it("rejects an unsupported file for an inaccessible section with the section error", async () => {
    const { store } = makeStore();
    const { deps } = makeDeps({
      parse: () => err("validation", "Only Markdown and plain-text files are supported.", "type"),
    });
    const result = await createExportService(store, deps).importFile(SECTION, file);
    expect(!result.ok && result.error.code).toBe("not_authorized");
  });

  it("reports a store failure while checking the section as service_unavailable", async () => {
    const { store } = makeStore();
    store.sectionEditable = async () => ({ editable: false, error: { message: "boom" } });
    const { deps, parseCalls } = makeDeps();
    const result = await createExportService(store, deps).importFile(SECTION, file);
    expect(!result.ok && result.error.code).toBe("service_unavailable");
    expect(parseCalls).toHaveLength(0);
  });
});

describe("importFile: rejected files (R11.6-R11.8)", () => {
  const rejections: [string, ReturnType<typeof err>][] = [
    ["unsupported type", err("validation", "Only Markdown and plain-text files are supported.", "type")],
    ["too big", err("validation", "Files can be at most 25 megabytes.", "size")],
    ["malformed", err("validation", "The file is malformed and could not be imported.", "file")],
  ];

  for (const [label, rejection] of rejections) {
    it(`returns the ${label} error unchanged and creates nothing`, async () => {
      const { store, inserted, calls } = makeStore({ editableSections: [SECTION] });
      const { deps, parseCalls } = makeDeps({ parse: () => rejection });
      const result = await createExportService(store, deps).importFile(SECTION, file);
      expect(result).toEqual(rejection);
      expect(parseCalls).toEqual([file]);
      expect(inserted).toHaveLength(0);
      expect(calls).toEqual(["sectionEditable"]);
    });
  }

  it("treats a parse that yields no pages as malformed and creates nothing", async () => {
    const { store, inserted } = makeStore({ editableSections: [SECTION] });
    const { deps } = makeDeps({ parse: () => ok([]) });
    const result = await createExportService(store, deps).importFile(SECTION, file);
    expect(!result.ok && result.error.code).toBe("validation");
    expect(inserted).toHaveLength(0);
  });

  it("reports a throwing parser as service_unavailable", async () => {
    const { store, inserted } = makeStore({ editableSections: [SECTION] });
    const { deps } = makeDeps({
      parse: () => {
        throw new Error("bad");
      },
    });
    const result = await createExportService(store, deps).importFile(SECTION, file);
    expect(!result.ok && result.error.code).toBe("service_unavailable");
    expect(inserted).toHaveLength(0);
  });
});

describe("importFile: creating pages (R11.5)", () => {
  it("creates every page in order with its document", async () => {
    const { store, inserted } = makeStore({ editableSections: [SECTION] });
    const imported = pages("One", "Two", "Three");
    const { deps } = makeDeps({ parse: () => ok(imported) });
    const result = await createExportService(store, deps).importFile(SECTION, file);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.pages.map((p) => p.title)).toEqual(["One", "Two", "Three"]);
    expect(result.value.pages.map((p) => p.id)).toEqual(inserted.map((p) => p.id));
    expect(inserted.map((p) => p.contentDoc)).toEqual(imported.map((p) => p.doc));
  });

  it("renames a title that already exists in the section", async () => {
    const { store } = makeStore({ editableSections: [SECTION], existingTitles: ["Notes", "Notes (2)"] });
    const { deps } = makeDeps({ parse: () => ok(pages("Notes")) });
    const result = await createExportService(store, deps).importFile(SECTION, file);
    expect(result.ok && result.value.pages.map((p) => p.title)).toEqual(["Notes (3)"]);
  });

  it("renames clashes inside the same file", async () => {
    const { store, inserted } = makeStore({ editableSections: [SECTION] });
    const { deps } = makeDeps({ parse: () => ok(pages("Intro", "Intro", "Intro")) });
    const result = await createExportService(store, deps).importFile(SECTION, file);
    expect(result.ok && result.value.pages.map((p) => p.title)).toEqual([
      "Intro",
      "Intro (2)",
      "Intro (3)",
    ]);
    expect(inserted).toHaveLength(3);
  });

  it("keeps renamed titles within 100 characters", async () => {
    const long = "y".repeat(100);
    const { store } = makeStore({ editableSections: [SECTION], existingTitles: [long] });
    const { deps } = makeDeps({ parse: () => ok(pages(long, long)) });
    const result = await createExportService(store, deps).importFile(SECTION, file);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const titles = result.value.pages.map((p) => p.title);
    expect(new Set(titles).size).toBe(2);
    for (const title of titles) expect(title.length).toBeLessThanOrEqual(100);
  });

  it("fails and cleans up when a title cannot be made unique within the attempt limit", async () => {
    const { store, deleted, inserted, calls } = makeStore({
      editableSections: [SECTION],
      insertOutcome: (index) => (index === 0 ? null : { code: "23505", message: "duplicate" }),
    });
    const { deps } = makeDeps({ parse: () => ok(pages("A", "B")) });
    const result = await createExportService(store, deps).importFile(SECTION, file);
    expect(!result.ok && result.error.code).toBe("validation");
    // The first page was created, then removed again.
    expect(inserted).toHaveLength(1);
    expect(deleted).toEqual([[inserted[0]?.id]]);
    // One successful insert, then MAX_TITLE_ATTEMPTS failed attempts.
    expect(calls.filter((call) => call === "insertPage")).toHaveLength(1 + MAX_TITLE_ATTEMPTS);
  });
});

describe("importFile: rollback (R11.5, R11.8)", () => {
  it("deletes exactly the pages created so far when a later page fails", async () => {
    const { store, inserted, deleted } = makeStore({
      editableSections: [SECTION],
      insertOutcome: (index) => (index === 2 ? { code: "XX000", message: "db down" } : null),
    });
    const { deps } = makeDeps({ parse: () => ok(pages("A", "B", "C", "D")) });
    const result = await createExportService(store, deps).importFile(SECTION, file);
    expect(result).toEqual(
      err("service_unavailable", "The import could not be completed. Please try again.")
    );
    expect(inserted.map((p) => p.title)).toEqual(["A", "B"]);
    expect(deleted).toEqual([inserted.map((p) => p.id)]);
  });

  it("maps a row level security failure to not_authorized and rolls back", async () => {
    for (const code of ["42501", "23503"]) {
      const { store, inserted, deleted } = makeStore({
        editableSections: [SECTION],
        insertOutcome: (index) => (index === 1 ? { code, message: "denied" } : null),
      });
      const { deps } = makeDeps({ parse: () => ok(pages("A", "B")) });
      const result = await createExportService(store, deps).importFile(SECTION, file);
      expect(result).toEqual(err("not_authorized", SECTION_NOT_ACCESSIBLE, "section"));
      expect(deleted).toEqual([inserted.map((p) => p.id)]);
    }
  });

  it("does not call deletePages when nothing was created", async () => {
    const { store, deleted, calls } = makeStore({
      editableSections: [SECTION],
      insertOutcome: () => ({ code: "42501", message: "denied" }),
    });
    const { deps } = makeDeps({ parse: () => ok(pages("A")) });
    const result = await createExportService(store, deps).importFile(SECTION, file);
    expect(result.ok).toBe(false);
    expect(deleted).toEqual([]);
    expect(calls).not.toContain("deletePages");
  });

  it("still reports the original failure when the rollback itself fails", async () => {
    const { store } = makeStore({
      editableSections: [SECTION],
      insertOutcome: (index) => (index === 1 ? { code: "XX000", message: "db down" } : null),
    });
    store.deletePages = async () => {
      throw new Error("also down");
    };
    const { deps } = makeDeps({ parse: () => ok(pages("A", "B")) });
    const result = await createExportService(store, deps).importFile(SECTION, file);
    expect(!result.ok && result.error.code).toBe("service_unavailable");
  });
});
