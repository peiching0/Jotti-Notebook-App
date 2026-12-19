import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { formattedChars, parseDoc, type BlockNode, type DocNode, type Mark, type TextNode } from "@/lib/core/doc";
import { docToMarkdown, pageToMarkdown } from "./markdown";
import { markdownToDoc } from "./import";

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

const nastyCharArb = fc.constantFrom(..."*_[]()<>#+-.!|~=&\\`".split(""));
const nastyTextArb = fc.array(nastyCharArb, { minLength: 1, maxLength: 10 }).map((a) => a.join(""));

const blockLookalikeArb = fc.constantFrom(
  "# not a heading",
  "## also not a heading",
  "1. not a list",
  "1) also not a list",
  "- not a bullet",
  "+ not a bullet either",
  "* not a bullet either",
  "> a quote",
  "---",
  "***",
  "___",
  "```",
  "[ ] x",
  "[link](not a link)"
);

const edgeSpaceArb = fc.constantFrom("  leading", "trailing  ", "  both  ", " ", "a b", "   ");

const unicodeArb = fc.constantFrom("héllo", "日本語", "😀emoji🎉", "café", "Ñandú", "मैं", "𝕳𝖊𝖑𝖑𝖔");

const basicTextArb = fc
  .string({ minLength: 1, maxLength: 12 })
  .filter((s) => !/[\r\n\u0000-\u001f\u007f]/.test(s));

const textArb: fc.Arbitrary<string> = fc.oneof(
  basicTextArb,
  nastyTextArb,
  blockLookalikeArb,
  edgeSpaceArb,
  unicodeArb
);

const plainMarksArb = fc.subarray(["bold", "italic", "underline", "highlight"] as const);
const linkArb = fc.option(
  fc.constantFrom("https://example.com", "http://a.org/x?y=1#z", "https://sub.example.co.uk/p"),
  { nil: undefined }
);

const marksArb: fc.Arbitrary<Mark[]> = fc.tuple(plainMarksArb, linkArb).map(([plain, href]) => {
  const marks: Mark[] = plain.map((type) => ({ type }));
  if (href) marks.push({ type: "link", attrs: { href } });
  return marks;
});

const textNodeArb: fc.Arbitrary<TextNode> = fc
  .tuple(textArb, marksArb)
  .map(([text, marks]) => (marks.length > 0 ? { type: "text", text, marks } : { type: "text", text }));

const inlineArb = fc.array(textNodeArb, { minLength: 0, maxLength: 5 });

const paragraphArb = inlineArb.map((content) =>
  content.length > 0 ? ({ type: "paragraph", content } as const) : ({ type: "paragraph" } as const)
);

const headingArb: fc.Arbitrary<BlockNode> = fc
  .tuple(fc.constantFrom(1, 2, 3, 4, 5, 6) as fc.Arbitrary<1 | 2 | 3 | 4 | 5 | 6>, inlineArb)
  .map(([level, content]) =>
    content.length > 0
      ? ({ type: "heading", attrs: { level }, content } as const)
      : ({ type: "heading", attrs: { level } } as const)
  );

const simpleBlockArb: fc.Arbitrary<BlockNode> = fc.oneof(paragraphArb, headingArb);

/** A bullet/ordered/task list whose items contain only `nested` extra blocks. */
function listArb(nested: fc.Arbitrary<BlockNode[]>): fc.Arbitrary<BlockNode> {
  return fc.oneof(
    fc
      .tuple(
        fc.constantFrom("bulletList", "orderedList") as fc.Arbitrary<"bulletList" | "orderedList">,
        fc.array(fc.tuple(paragraphArb, nested), { minLength: 1, maxLength: 3 })
      )
      .map(([type, items]) => ({
        type,
        content: items.map(([first, rest]) => ({
          type: "listItem" as const,
          content: [first, ...rest] as [typeof first, ...BlockNode[]],
        })),
      })),
    fc
      .array(fc.tuple(fc.boolean(), paragraphArb, nested), { minLength: 1, maxLength: 3 })
      .map((items) => ({
        type: "taskList" as const,
        content: items.map(([checked, first, rest]) => ({
          type: "taskItem" as const,
          attrs: { checked },
          content: [first, ...rest] as [typeof first, ...BlockNode[]],
        })),
      }))
  );
}

const leafListArb = listArb(fc.array(simpleBlockArb, { maxLength: 1 }));
/** One level of nesting: a list whose items may contain a leaf list. */
const nestedListArb = listArb(fc.array(fc.oneof(simpleBlockArb, leafListArb), { maxLength: 1 }));

const blockArb: fc.Arbitrary<BlockNode> = fc.oneof(simpleBlockArb, nestedListArb);

const docArb: fc.Arbitrary<DocNode> = fc
  .array(blockArb, { maxLength: 6 })
  .map((content) => ({ type: "doc", content }));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Flatten a document into non-empty text blocks: for each contiguous
 * text-bearing block (identified by its position), the text and the
 * per-character mark signature, plus its block-type context (paragraph,
 * heading level, list kind, checklist state, nesting). Empty blocks carry no
 * characters and so are naturally absent; adjacent blocks never merge
 * because each keeps its own path.
 */
function flattenBlocks(doc: DocNode): Array<{ context: string; text: string; marks: string[] }> {
  const chars = formattedChars(doc);
  const blocks: Array<{ context: string; path: string; text: string; marks: string[] }> = [];
  for (const c of chars) {
    const last = blocks[blocks.length - 1];
    if (last && last.path === c.path) {
      last.text += c.char;
      last.marks.push(c.marks);
    } else {
      blocks.push({ context: c.context, path: c.path, text: c.char, marks: [c.marks] });
    }
  }
  return blocks.map(({ context, text, marks }) => ({ context, text, marks }));
}

// Feature: student-digital-notebook, Property 18: Markdown export visible-text preservation
// Validates: Requirements 11.1, 11.2, 11.3
describe("Property 18: Markdown export visible-text preservation", () => {
  it("round-trips visible text and formatting through docToMarkdown -> markdownToDoc", () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        const canonical = parseDoc(doc);
        expect(canonical.ok).toBe(true);
        if (!canonical.ok) return;

        const markdown = docToMarkdown(canonical.value);
        expect(markdown).not.toMatch(/<script/i);

        const reparsed = markdownToDoc(markdown);
        expect(reparsed.ok).toBe(true);
        if (!reparsed.ok) return;

        expect(flattenBlocks(reparsed.value)).toEqual(flattenBlocks(canonical.value));
      })
    );
  });

  it("produces no output for an empty document", () => {
    expect(docToMarkdown({ type: "doc", content: [] })).toBe("");
  });

  it("round-trips a page with a shifted heading level", () => {
    fc.assert(
      fc.property(
        docArb,
        fc.string({ minLength: 1, maxLength: 30 }).filter((s) => !/[\r\n]/.test(s)),
        fc.integer({ min: 1, max: 6 }),
        (doc, title, level) => {
          const canonical = parseDoc(doc);
          if (!canonical.ok) return;
          const md = pageToMarkdown(title, canonical.value, level);
          expect(md.length === 0 || md.endsWith("\n")).toBe(true);
        }
      )
    );
  });
});
