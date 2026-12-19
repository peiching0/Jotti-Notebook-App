/**
 * PDF renderer tests (R11.1, R11.3).
 *
 * Layout properties run against `layoutParts` with a fake, deterministic font
 * (cheap, 100 runs). Properties that render real PDFs use fewer runs.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";

import type {
  BlockNode,
  BulletListNode,
  DocNode,
  HeadingNode,
  ListItemNode,
  OrderedListNode,
  ParagraphNode,
  TaskItemNode,
  TaskListNode,
  TextNode,
} from "@/lib/core/doc";
import type { PdfPart } from "./types";
import { renderPdf, toPdfSafeText } from "./pdf";
import {
  CONTENT_BOTTOM,
  LIST_INDENT,
  PAGE_MARGIN,
  PAGE_WIDTH,
  isWinAnsiCodePoint,
  layoutParts,
  type FontStyle,
  type LaidOutLine,
  type PdfLayout,
} from "./pdf-layout";

const EPS = 0.01;
const RIGHT_EDGE = PAGE_WIDTH - PAGE_MARGIN;

/** Width = 0.5 em per UTF-16 unit. A body character is 5.5 pt wide. */
const fakeMeasure = (text: string, _style: FontStyle, size: number): number =>
  text.length * size * 0.5;

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

const TEXT_ALPHABET = [..."abcdefXYZ0189 .,;:!?-'\"()éñüÉÀçß£©"].concat([" ", " ", " "]);

const textArb = fc
  .array(fc.constantFrom(...TEXT_ALPHABET), { minLength: 1, maxLength: 140 })
  .map((chars) => chars.join(""));

const textNodeArb: fc.Arbitrary<TextNode> = fc
  .record({
    text: textArb,
    bold: fc.boolean(),
    italic: fc.boolean(),
    underline: fc.boolean(),
    highlight: fc.boolean(),
    link: fc.boolean(),
  })
  .map(({ text, bold, italic, underline, highlight, link }) => {
    const marks: TextNode["marks"] = [];
    if (bold) marks.push({ type: "bold" });
    if (italic) marks.push({ type: "italic" });
    if (underline) marks.push({ type: "underline" });
    if (highlight) marks.push({ type: "highlight" });
    if (link) marks.push({ type: "link", attrs: { href: "https://example.com/a?b=1" } });
    const node: TextNode = { type: "text", text };
    if (marks.length > 0) node.marks = marks;
    return node;
  });

const paragraphArb: fc.Arbitrary<ParagraphNode> = fc
  .array(textNodeArb, { maxLength: 4 })
  .map((content): ParagraphNode => (content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" }));

const headingArb: fc.Arbitrary<HeadingNode> = fc
  .tuple(fc.integer({ min: 1, max: 6 }), fc.array(textNodeArb, { minLength: 1, maxLength: 2 }))
  .map(
    ([level, content]): HeadingNode => ({
      type: "heading",
      attrs: { level: level as HeadingNode["attrs"]["level"] },
      content,
    })
  );

type ListKind = "bullet" | "ordered" | "task";

function makeList(kind: ListKind, items: Array<[ParagraphNode, ...BlockNode[]]>, checks: boolean[]): BlockNode {
  if (kind === "task") {
    const content: TaskItemNode[] = items.map((item, i) => ({
      type: "taskItem",
      attrs: { checked: checks[i % checks.length] ?? false },
      content: item,
    }));
    const list: TaskListNode = { type: "taskList", content };
    return list;
  }
  const content: ListItemNode[] = items.map((item) => ({ type: "listItem", content: item }));
  const list: BulletListNode | OrderedListNode =
    kind === "bullet" ? { type: "bulletList", content } : { type: "orderedList", content };
  return list;
}

const kindArb = fc.constantFrom<ListKind>("bullet", "ordered", "task");
const checksArb = fc.array(fc.boolean(), { minLength: 1, maxLength: 4 });

const flatListArb: fc.Arbitrary<BlockNode> = fc
  .tuple(kindArb, fc.array(paragraphArb, { minLength: 1, maxLength: 4 }), checksArb)
  .map(([kind, paragraphs, checks]) =>
    makeList(kind, paragraphs.map((p): [ParagraphNode] => [p]), checks)
  );

const nestedListArb: fc.Arbitrary<BlockNode> = fc
  .tuple(
    kindArb,
    fc.array(fc.tuple(paragraphArb, fc.option(flatListArb, { nil: undefined })), {
      minLength: 1,
      maxLength: 3,
    }),
    checksArb
  )
  .map(([kind, entries, checks]) =>
    makeList(
      kind,
      entries.map(([p, nested]): [ParagraphNode, ...BlockNode[]] => (nested ? [p, nested] : [p])),
      checks
    )
  );

const blockArb: fc.Arbitrary<BlockNode> = fc.oneof(
  paragraphArb,
  headingArb,
  flatListArb,
  nestedListArb
);

const docArb: fc.Arbitrary<DocNode> = fc
  .array(blockArb, { maxLength: 8 })
  .map((content): DocNode => ({ type: "doc", content }));

const partArb: fc.Arbitrary<PdfPart> = fc.oneof(
  fc
    .tuple(
      fc.constantFrom<1 | 2 | 3>(1, 2, 3),
      textArb.filter((text) => text.trim().length > 0)
    )
    .map(([level, text]): PdfPart => ({ kind: "heading", level, text })),
  docArb.map((doc): PdfPart => ({ kind: "doc", doc }))
);

const partsArb = fc.array(partArb, { maxLength: 4 });

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function flagsKey(flags: {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  highlight: boolean;
  link: string | null;
}): string {
  return [
    flags.bold ? "b" : "-",
    flags.italic ? "i" : "-",
    flags.underline ? "u" : "-",
    flags.highlight ? "h" : "-",
    flags.link ?? "",
  ].join("");
}

function nodeFlags(node: TextNode): Parameters<typeof flagsKey>[0] {
  const has = (type: string): boolean => (node.marks ?? []).some((m) => m.type === type);
  const link = (node.marks ?? []).find((m) => m.type === "link");
  return {
    bold: has("bold"),
    italic: has("italic"),
    underline: has("underline"),
    highlight: has("highlight"),
    link: link?.attrs?.href ?? null,
  };
}

/** Source characters with their formatting, in document order. */
function expectedChars(parts: readonly PdfPart[]): string[] {
  const out: string[] = [];
  const plain = flagsKey({ bold: false, italic: false, underline: false, highlight: false, link: null });

  const walk = (block: BlockNode): void => {
    switch (block.type) {
      case "paragraph":
      case "heading":
        for (const node of block.content ?? []) {
          const key = flagsKey(nodeFlags(node));
          for (const ch of node.text) out.push(ch + key);
        }
        break;
      case "bulletList":
      case "orderedList":
      case "taskList":
        for (const item of block.content) for (const child of item.content) walk(child);
        break;
    }
  };

  for (const part of parts) {
    if (part.kind === "heading") {
      for (const ch of part.text) out.push(ch + plain);
    } else {
      for (const block of part.doc.content) walk(block);
    }
  }
  return out;
}

function laidOutChars(layout: PdfLayout): string[] {
  const out: string[] = [];
  for (const page of layout.pages) {
    for (const line of page.lines) {
      for (const run of line.runs) {
        const key = flagsKey(run);
        for (const ch of run.text) out.push(ch + key);
      }
    }
  }
  return out;
}

function allLines(layout: PdfLayout): LaidOutLine[] {
  return layout.pages.flatMap((page) => page.lines);
}

function paragraph(text: string, marks?: TextNode["marks"]): ParagraphNode {
  const node: TextNode = { type: "text", text };
  if (marks) node.marks = marks;
  return { type: "paragraph", content: [node] };
}

function docPart(...content: BlockNode[]): PdfPart {
  return { kind: "doc", doc: { type: "doc", content } };
}

async function pageCount(bytes: Uint8Array): Promise<number> {
  return (await PDFDocument.load(bytes)).getPageCount();
}

// ---------------------------------------------------------------------------
// renderPdf
// ---------------------------------------------------------------------------

describe("renderPdf", () => {
  it("returns a parseable PDF with the title, creator and dates set", async () => {
    const parts: PdfPart[] = [
      { kind: "heading", level: 1, text: "Biology" },
      docPart(paragraph("Cells are the basic unit of life.")),
    ];
    const before = Date.now();
    const bytes = await renderPdf(parts, { title: "Biology notes" });

    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(1);
    expect(pdf.getTitle()).toBe("Biology notes");
    expect(pdf.getCreator()).toBe("Jotti");
    const created = pdf.getCreationDate();
    expect(created).toBeDefined();
    expect(Math.abs((created?.getTime() ?? 0) - before)).toBeLessThan(60_000);
  });

  it("replaces unencodable characters in the title", async () => {
    const pdf = await PDFDocument.load(await renderPdf([], { title: "Notes 日本語 😀" }));
    expect(pdf.getTitle()).toBe("Notes ??? ?");
  });

  it("produces a valid one-page PDF for empty parts", async () => {
    const bytes = await renderPdf([]);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    expect(await pageCount(bytes)).toBe(1);
  });

  it("renders every kind of content without throwing", async () => {
    const parts: PdfPart[] = [
      { kind: "heading", level: 1, text: "Notebook" },
      { kind: "heading", level: 2, text: "Section" },
      { kind: "heading", level: 3, text: "Page" },
      docPart(
        { type: "heading", attrs: { level: 4 }, content: [{ type: "text", text: "Sub" }] },
        paragraph("bold", [{ type: "bold" }]),
        paragraph("both", [{ type: "bold" }, { type: "italic" }]),
        paragraph("hl", [{ type: "underline" }, { type: "highlight" }]),
        {
          type: "taskList",
          content: [
            { type: "taskItem", attrs: { checked: true }, content: [paragraph("done")] },
            { type: "taskItem", attrs: { checked: false }, content: [paragraph("todo")] },
          ],
        },
        {
          type: "orderedList",
          content: [
            {
              type: "listItem",
              content: [
                paragraph("one"),
                { type: "bulletList", content: [{ type: "listItem", content: [paragraph("nested")] }] },
              ],
            },
          ],
        }
      ),
    ];
    const bytes = await renderPdf(parts, { title: "All" });
    expect(await pageCount(bytes)).toBeGreaterThanOrEqual(1);
  });

  it("adds real link annotations for http(s) links", async () => {
    const href = "https://example.com/path?q=1";
    const bytes = await renderPdf([
      docPart(
        paragraph("see "),
        paragraph("the docs", [{ type: "link", attrs: { href } }]),
        paragraph("bad", [{ type: "link", attrs: { href: "javascript:alert(1)" } }])
      ),
    ]);
    const pdf = await PDFDocument.load(bytes);
    const annots = pdf.getPages()[0]?.node.Annots();
    expect(annots).toBeInstanceOf(PDFArray);
    expect(annots?.size()).toBe(1);

    const annot = annots?.lookup(0, PDFDict);
    expect(annot?.get(PDFName.of("Subtype"))).toBe(PDFName.of("Link"));
    const action = annot?.lookup(PDFName.of("A"), PDFDict);
    expect(action?.get(PDFName.of("S"))).toBe(PDFName.of("URI"));
    expect(action?.lookup(PDFName.of("URI"), PDFString).decodeText()).toBe(href);
  });

  it("renders generated documents into valid PDFs", async () => {
    await fc.assert(
      fc.asyncProperty(partsArb, async (parts) => {
        const bytes = await renderPdf(parts, { title: "Generated" });
        expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
        expect(await pageCount(bytes)).toBeGreaterThanOrEqual(1);
      }),
      { numRuns: 25 }
    );
  }, 120_000);

  it("never throws for arbitrary UTF-16 text, including lone surrogates and control characters", async () => {
    const unitsArb = fc
      .array(fc.integer({ min: 0, max: 0xffff }), { maxLength: 80 })
      .map((codes) => String.fromCharCode(...codes));
    await fc.assert(
      fc.asyncProperty(unitsArb, async (text) => {
        const bytes = await renderPdf(
          [
            { kind: "heading", level: 2, text },
            docPart(paragraph(text, [{ type: "bold" }]), paragraph(text)),
          ],
          { title: text }
        );
        expect(await pageCount(bytes)).toBeGreaterThanOrEqual(1);
      }),
      { numRuns: 25 }
    );
  }, 120_000);

  it("skips unknown nodes and parts", async () => {
    const weird = {
      type: "doc",
      content: [
        { type: "video", src: "x" },
        paragraph("kept"),
        null,
        42,
        {
          type: "bulletList",
          content: [
            { type: "weird" },
            { type: "listItem", content: [paragraph("item"), { type: "mystery" }] },
          ],
        },
        { type: "heading", attrs: { level: 99 }, content: [{ type: "text", text: "H" }] },
      ],
    };
    const parts = [
      { kind: "banner", text: "x" },
      { kind: "doc", doc: weird },
      { kind: "doc", doc: null },
      { kind: "heading", level: 7, text: 5 },
    ] as unknown as PdfPart[];

    const layout = layoutParts(parts, fakeMeasure);
    const text = allLines(layout)
      .flatMap((l) => l.runs.map((r) => r.text))
      .join("|");
    expect(text).toBe("kept|item|H");

    const bytes = await renderPdf(parts);
    expect(await pageCount(bytes)).toBeGreaterThanOrEqual(1);
  });

  it("renders 5,000 paragraphs quickly and over several pages", async () => {
    const blocks: BlockNode[] = [];
    for (let i = 0; i < 5000; i++) {
      blocks.push(
        paragraph(`Paragraph ${i}: lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod.`)
      );
    }
    const started = Date.now();
    const bytes = await renderPdf([docPart(...blocks)], { title: "Big" });
    const elapsed = Date.now() - started;

    // A regression guard, not a benchmark: this takes about 1 s on an idle
    // machine, and the test suite often runs next to a production build.
    expect(elapsed).toBeLessThan(30_000);
    expect(await pageCount(bytes)).toBeGreaterThan(10);
  }, 60_000);

  it("does not throw for 100,000 characters in one paragraph", async () => {
    const prose = "lorem ipsum ".repeat(8334).slice(0, 100_000);
    const proseBytes = await renderPdf([docPart(paragraph(prose))]);
    expect(await pageCount(proseBytes)).toBeGreaterThan(1);

    const unbroken = "a".repeat(100_000);
    const unbrokenBytes = await renderPdf([docPart(paragraph(unbroken))]);
    expect(await pageCount(unbrokenBytes)).toBeGreaterThan(1);
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Text fidelity (R11.1, R11.3)
// ---------------------------------------------------------------------------

describe("layoutParts text fidelity", () => {
  it("keeps every source character once, in order, with its formatting", () => {
    fc.assert(
      fc.property(partsArb, (parts) => {
        const layout = layoutParts(parts, fakeMeasure);
        expect(laidOutChars(layout).join("\u0001")).toBe(expectedChars(parts).join("\u0001"));
      })
    );
  });

  it("does not count list markers as text", () => {
    const layout = layoutParts(
      [
        docPart({
          type: "bulletList",
          content: [{ type: "listItem", content: [paragraph("alpha")] }],
        }),
      ],
      fakeMeasure
    );
    const lines = allLines(layout);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.marker?.kind).toBe("bullet");
    expect(lines[0]?.runs.map((r) => r.text).join("")).toBe("alpha");
  });
});

// ---------------------------------------------------------------------------
// Wrapping and pagination
// ---------------------------------------------------------------------------

describe("layoutParts wrapping", () => {
  it("never lets visible content pass the right margin", () => {
    fc.assert(
      fc.property(partsArb, (parts) => {
        for (const line of allLines(layoutParts(parts, fakeMeasure))) {
          expect(line.contentRight).toBeLessThanOrEqual(RIGHT_EDGE + EPS);
          for (const run of line.runs) expect(run.x).toBeGreaterThanOrEqual(line.left - EPS);
        }
      })
    );
  });

  it("wraps at word boundaries", () => {
    const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    const lines = allLines(layoutParts([docPart(paragraph(words))], fakeMeasure));
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines.slice(0, -1)) {
      const text = line.runs.map((r) => r.text).join("");
      // Every line ends on a whole word followed by its space.
      expect(text.endsWith(" ")).toBe(true);
    }
    expect(lines.flatMap((l) => l.runs.map((r) => r.text)).join("")).toBe(words);
  });

  it("hard-breaks a word longer than the line", () => {
    const word = "x".repeat(500);
    const lines = allLines(layoutParts([docPart(paragraph(word))], fakeMeasure));
    // 483.28 pt / 5.5 pt = 87 characters per line.
    expect(lines.length).toBe(Math.ceil(500 / 87));
    for (const line of lines) {
      expect(line.contentRight).toBeLessThanOrEqual(RIGHT_EDGE + EPS);
    }
    expect(lines.map((l) => l.runs.map((r) => r.text).join("")).join("")).toBe(word);
  });

  it("hard-breaks a long word that has formatting changes inside it", () => {
    const content: TextNode[] = [
      { type: "text", text: "a".repeat(60) },
      { type: "text", text: "b".repeat(60), marks: [{ type: "bold" }] },
    ];
    const lines = allLines(layoutParts([docPart({ type: "paragraph", content })], fakeMeasure));
    expect(lines.length).toBe(2);
    expect(lines[0]?.runs.map((r) => [r.text.length, r.bold])).toEqual([
      [60, false],
      [27, true],
    ]);
  });

  it("keeps an unbroken word together when a short word precedes it", () => {
    const lines = allLines(
      layoutParts([docPart(paragraph(`${"a".repeat(60)} ${"b".repeat(60)}`))], fakeMeasure)
    );
    expect(lines).toHaveLength(2);
    expect(lines[1]?.runs.map((r) => r.text).join("")).toBe("b".repeat(60));
  });

  it("keeps a blank paragraph as one empty line", () => {
    const lines = allLines(layoutParts([docPart({ type: "paragraph" })], fakeMeasure));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.runs).toHaveLength(0);
  });
});

describe("layoutParts pagination", () => {
  it("returns one empty page for no parts", () => {
    const layout = layoutParts([], fakeMeasure);
    expect(layout.pages).toHaveLength(1);
    expect(layout.pages[0]?.lines).toHaveLength(0);
  });

  it("starts new pages when content overflows and stays inside the margins", () => {
    const blocks: BlockNode[] = Array.from({ length: 150 }, (_, i) => paragraph(`Line number ${i}`));
    const layout = layoutParts([docPart(...blocks)], fakeMeasure);
    expect(layout.pages.length).toBeGreaterThan(1);

    for (const page of layout.pages) {
      expect(page.lines.length).toBeGreaterThan(0);
      let previous = -Infinity;
      for (const line of page.lines) {
        expect(line.top).toBeGreaterThanOrEqual(PAGE_MARGIN - EPS);
        expect(line.top + line.height).toBeLessThanOrEqual(CONTENT_BOTTOM + EPS);
        expect(line.top).toBeGreaterThan(previous);
        previous = line.top;
      }
    }
  });

  it("keeps every line inside the margins for generated documents", () => {
    fc.assert(
      fc.property(partsArb, (parts) => {
        const layout = layoutParts(parts, fakeMeasure);
        expect(layout.pages.length).toBeGreaterThanOrEqual(1);
        for (const line of allLines(layout)) {
          expect(line.top).toBeGreaterThanOrEqual(PAGE_MARGIN - EPS);
          expect(line.top + line.height).toBeLessThanOrEqual(CONTENT_BOTTOM + EPS);
        }
      })
    );
  });

  it("never leaves a heading as the last line of a page that has more content", () => {
    const filler = fc.array(fc.oneof(paragraphArb, headingArb), { minLength: 20, maxLength: 90 });
    fc.assert(
      fc.property(filler, (content) => {
        const layout = layoutParts([{ kind: "doc", doc: { type: "doc", content } }], fakeMeasure);
        layout.pages.slice(0, -1).forEach((page) => {
          const last = page.lines[page.lines.length - 1];
          expect(last?.heading).toBe(false);
        });
      })
    );
  });

  it("moves a heading to the next page when fewer than two lines fit after it", () => {
    // Fill the page so that only a heading fits at the bottom.
    const lineHeight = 11 * 1.35;
    const perPage = Math.floor((CONTENT_BOTTOM - PAGE_MARGIN) / (lineHeight + 6));
    const blocks: BlockNode[] = Array.from({ length: perPage - 1 }, (_, i) => paragraph(`p${i}`));
    blocks.push({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Title" }] });
    blocks.push(paragraph("after one"), paragraph("after two"));
    const layout = layoutParts([docPart(...blocks)], fakeMeasure);

    for (const page of layout.pages.slice(0, -1)) {
      expect(page.lines[page.lines.length - 1]?.heading).toBe(false);
    }
    const headingPage = layout.pages.findIndex((p) => p.lines.some((l) => l.heading));
    const page = layout.pages[headingPage];
    const headingIndex = page?.lines.findIndex((l) => l.heading) ?? -1;
    expect(headingIndex).toBeGreaterThanOrEqual(0);
    // The heading is followed by body text on the same page.
    expect(page?.lines[headingIndex + 1]?.heading).toBe(false);
  });

  it("keeps consecutive headings together with the text that follows", () => {
    const blocks: BlockNode[] = Array.from({ length: 55 }, (_, i) => paragraph(`p${i}`));
    for (let i = 0; i < 4; i++) {
      blocks.push({ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: `H${i}` }] });
    }
    blocks.push(paragraph("tail"));
    const layout = layoutParts(
      [{ kind: "heading", level: 1, text: "A" }, { kind: "heading", level: 2, text: "B" }, docPart(...blocks)],
      fakeMeasure
    );
    layout.pages.slice(0, -1).forEach((page) => {
      expect(page.lines[page.lines.length - 1]?.heading).toBe(false);
    });
  });

  it("uses the requested heading sizes", () => {
    const sizes = (parts: PdfPart[]): number[] =>
      allLines(layoutParts(parts, fakeMeasure)).map((l) => l.size);
    expect(
      sizes([
        { kind: "heading", level: 1, text: "a" },
        { kind: "heading", level: 2, text: "b" },
        { kind: "heading", level: 3, text: "c" },
      ])
    ).toEqual([22, 17, 14]);

    const levels: HeadingNode["attrs"]["level"][] = [1, 2, 3, 4, 5, 6];
    const doc = docPart(
      ...levels.map((level): BlockNode => ({
        type: "heading",
        attrs: { level },
        content: [{ type: "text", text: "h" }],
      }))
    );
    expect(sizes([doc])).toEqual([20, 17, 15, 13, 12, 11]);
  });
});

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

describe("layoutParts lists", () => {
  const item = (text: string, ...rest: BlockNode[]): ListItemNode => ({
    type: "listItem",
    content: [paragraph(text), ...rest],
  });

  it("renumbers each ordered list from 1", () => {
    const list = (...texts: string[]): BlockNode => ({
      type: "orderedList",
      content: texts.map((t) => item(t)),
    });
    const layout = layoutParts([docPart(list("a", "b", "c"), paragraph("gap"), list("d", "e"))], fakeMeasure);
    const labels = allLines(layout)
      .map((l) => l.marker?.label)
      .filter((label): label is string => label !== undefined);
    expect(labels).toEqual(["1.", "2.", "3.", "1.", "2."]);
  });

  it("indents nested lists by 18 pt per level", () => {
    const nested: BlockNode = {
      type: "bulletList",
      content: [
        item("top", {
          type: "bulletList",
          content: [
            item("mid", { type: "bulletList", content: [item("deep")] }),
          ],
        }),
      ],
    };
    const lines = allLines(layoutParts([docPart(nested)], fakeMeasure));
    expect(lines.map((l) => l.left)).toEqual([
      PAGE_MARGIN + LIST_INDENT,
      PAGE_MARGIN + 2 * LIST_INDENT,
      PAGE_MARGIN + 3 * LIST_INDENT,
    ]);
    expect(lines.map((l) => l.marker?.x)).toEqual([
      PAGE_MARGIN,
      PAGE_MARGIN + LIST_INDENT,
      PAGE_MARGIN + 2 * LIST_INDENT,
    ]);
  });

  it("aligns wrapped lines of an item with the item text", () => {
    const long = Array.from({ length: 80 }, (_, i) => `w${i}`).join(" ");
    const lines = allLines(
      layoutParts(
        [docPart({ type: "bulletList", content: [item(long), item("next")] })],
        fakeMeasure
      )
    );
    const first = lines[0];
    expect(lines.length).toBeGreaterThan(2);
    expect(first?.marker).not.toBeNull();
    const itemLines = lines.slice(0, -1);
    for (const line of itemLines) expect(line.left).toBe(PAGE_MARGIN + LIST_INDENT);
    for (const line of itemLines.slice(1)) expect(line.marker).toBeNull();
    expect(first?.runs[0]?.x).toBe(PAGE_MARGIN + LIST_INDENT);
  });

  it("records task state on the marker", () => {
    const layout = layoutParts(
      [
        docPart({
          type: "taskList",
          content: [
            { type: "taskItem", attrs: { checked: true }, content: [paragraph("done")] },
            { type: "taskItem", attrs: { checked: false }, content: [paragraph("todo")] },
          ],
        }),
      ],
      fakeMeasure
    );
    expect(allLines(layout).map((l) => [l.marker?.kind, l.marker?.checked])).toEqual([
      ["task", true],
      ["task", false],
    ]);
  });
});

// ---------------------------------------------------------------------------
// Text encoding
// ---------------------------------------------------------------------------

describe("toPdfSafeText", () => {
  it("leaves ASCII and Latin-1 unchanged", () => {
    const ascii = Array.from({ length: 0x5f }, (_, i) => String.fromCharCode(0x20 + i)).join("");
    const latin1 = Array.from({ length: 0x60 }, (_, i) => String.fromCharCode(0xa0 + i)).join("");
    expect(toPdfSafeText(ascii)).toBe(ascii);
    expect(toPdfSafeText(latin1)).toBe(latin1);
    expect(toPdfSafeText("café señor über")).toBe("café señor über");
    expect(toPdfSafeText("€ “quoted” — … •")).toBe("€ “quoted” — … •");
  });

  it("replaces each unencodable code point with one question mark", () => {
    expect(toPdfSafeText("日本語")).toBe("???");
    expect(toPdfSafeText("😀")).toBe("?");
    expect(toPdfSafeText("a😀b日c")).toBe("a?b?c");
    expect(toPdfSafeText("Привет")).toBe("??????");
  });

  it("expands tabs and turns line breaks into spaces", () => {
    expect(toPdfSafeText("a\tb")).toBe("a    b");
    expect(toPdfSafeText("a\r\nb\nc")).toBe("a b c");
  });

  it("never throws on lone surrogates and control characters", () => {
    expect(toPdfSafeText("\uD800")).toBe("?");
    expect(toPdfSafeText("a\uDC00b")).toBe("a?b");
    expect(toPdfSafeText("\u0000\u0007\u007f\u0085")).toBe("????");
  });

  it("only produces characters the standard font can encode", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBoldOblique);

    // The WinAnsi table is a subset of what pdf-lib's embedded fonts support.
    for (const face of [font, bold]) {
      const supported = new Set(face.getCharacterSet());
      for (let cp = 0; cp <= 0xffff; cp++) {
        if (isWinAnsiCodePoint(cp)) expect(supported.has(cp)).toBe(true);
      }
    }

    const unitsArb = fc
      .array(fc.integer({ min: 0, max: 0xffff }), { maxLength: 120 })
      .map((codes) => String.fromCharCode(...codes));
    fc.assert(
      fc.property(unitsArb, (text) => {
        const safe = toPdfSafeText(text);
        expect(() => font.encodeText(safe)).not.toThrow();
        expect(() => font.widthOfTextAtSize(safe, 11)).not.toThrow();
      })
    );
  });
});
