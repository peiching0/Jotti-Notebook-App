import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  MAX_CONTENT_CHARS,
  appendChecklistItem,
  deserializeDoc,
  formattedChars,
  isAllowedLinkUrl,
  listChecklist,
  parseDoc,
  serializeDoc,
  setChecklistItemCompleted,
  validateLinkUrl,
  visibleLength,
  visibleText,
  type BlockNode,
  type DocNode,
  type Mark,
  type TextNode,
} from "./doc";

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

const textArb = fc.oneof(
  fc.string({ minLength: 1, maxLength: 20 }),
  fc.constantFrom("héllo", "日本語", "😀 emoji", "a\tb", "  spaced  ", "line\nbreak")
);

const plainMarksArb = fc.subarray(["bold", "italic", "underline", "highlight"] as const);
const linkArb = fc.option(
  fc.constantFrom("https://example.com", "http://a.org/x?y=1#z", "https://sub.example.co.uk/p"),
  { nil: undefined }
);

/** Marks in canonical order (bold, italic, underline, highlight, link). */
const marksArb: fc.Arbitrary<Mark[]> = fc.tuple(plainMarksArb, linkArb).map(([plain, href]) => {
  const marks: Mark[] = plain.map((type) => ({ type }));
  if (href) marks.push({ type: "link", attrs: { href } });
  return marks;
});

const textNodeArb: fc.Arbitrary<TextNode> = fc
  .tuple(textArb, marksArb)
  .map(([text, marks]) => (marks.length > 0 ? { type: "text", text, marks } : { type: "text", text }));

const inlineArb = fc.array(textNodeArb, { maxLength: 4 });

const paragraphArb = inlineArb.map((content) =>
  content.length > 0 ? ({ type: "paragraph", content } as const) : ({ type: "paragraph" } as const)
);

const simpleBlockArb: fc.Arbitrary<BlockNode> = fc.oneof(
  paragraphArb,
  fc
    .tuple(fc.constantFrom(1, 2, 3, 4, 5, 6) as fc.Arbitrary<1 | 2 | 3 | 4 | 5 | 6>, inlineArb)
    .map(([level, content]) =>
      content.length > 0
        ? ({ type: "heading", attrs: { level }, content } as const)
        : ({ type: "heading", attrs: { level } } as const)
    )
);

const listBlockArb = (nested: fc.Arbitrary<BlockNode[]>): fc.Arbitrary<BlockNode> =>
  fc.oneof(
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

const innerBlocksArb = fc.array(simpleBlockArb, { maxLength: 1 });
const blockArb: fc.Arbitrary<BlockNode> = fc.oneof(
  simpleBlockArb,
  listBlockArb(innerBlocksArb)
);

const docArb: fc.Arbitrary<DocNode> = fc
  .array(blockArb, { maxLength: 6 })
  .map((content) => ({ type: "doc", content }));

// ---------------------------------------------------------------------------
// Property 1
// ---------------------------------------------------------------------------

// Feature: student-digital-notebook, Property 1: Rich-text save/load round-trip
// Validates: Requirements 3.5, 3.6, 15.5, 15.6
describe("Property 1: Rich-text save/load round-trip", () => {
  it("keeps identical visible text and per-character formatting through serialize/deserialize", () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        const stored = parseDoc(doc);
        expect(stored.ok).toBe(true);
        if (!stored.ok) return;

        const loaded = deserializeDoc(serializeDoc(stored.value));
        expect(loaded.ok).toBe(true);
        if (!loaded.ok) return;

        expect(visibleText(loaded.value)).toBe(visibleText(doc));
        expect(visibleLength(loaded.value)).toBe(visibleLength(doc));
        expect(formattedChars(loaded.value)).toEqual(formattedChars(doc));
      })
    );
  });

  it("is idempotent: canonicalizing twice changes nothing", () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        const once = parseDoc(doc);
        expect(once.ok).toBe(true);
        if (!once.ok) return;
        expect(parseDoc(once.value)).toEqual(once);
        expect(deserializeDoc(serializeDoc(once.value))).toEqual(once);
      })
    );
  });

  it("round-trips a document of exactly the maximum length", () => {
    const doc: DocNode = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "a".repeat(MAX_CONTENT_CHARS) }] },
      ],
    };
    const parsed = parseDoc(doc);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(visibleLength(parsed.value)).toBe(MAX_CONTENT_CHARS);
    const loaded = deserializeDoc(serializeDoc(parsed.value));
    expect(loaded).toEqual(parsed);
  });
});

// ---------------------------------------------------------------------------
// Parsing rules
// ---------------------------------------------------------------------------

describe("parseDoc canonicalization", () => {
  it("merges adjacent text with identical marks and drops empty text", () => {
    const result = parseDoc({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Hel", marks: [{ type: "bold" }] },
            { type: "text", text: "" },
            { type: "text", text: "lo", marks: [{ type: "bold" }] },
            { type: "text", text: "!" },
          ],
        },
      ],
    });
    expect(result).toEqual({
      ok: true,
      value: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Hello", marks: [{ type: "bold" }] },
              { type: "text", text: "!" },
            ],
          },
        ],
      },
    });
  });

  it("orders and de-duplicates marks, and drops unknown attributes", () => {
    const result = parseDoc({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { textAlign: "center" },
          content: [
            {
              type: "text",
              text: "x",
              marks: [
                { type: "link", attrs: { href: "https://example.com", target: "_blank", rel: "nofollow" } },
                { type: "bold" },
                { type: "bold" },
                { type: "highlight", attrs: { color: "red" } },
              ],
            },
          ],
        },
      ],
    });
    expect(result).toEqual({
      ok: true,
      value: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "x",
                marks: [
                  { type: "bold" },
                  { type: "highlight" },
                  { type: "link", attrs: { href: "https://example.com" } },
                ],
              },
            ],
          },
        ],
      },
    });
  });

  it("accepts the empty document", () => {
    expect(parseDoc({ type: "doc", content: [] })).toEqual({
      ok: true,
      value: { type: "doc", content: [] },
    });
    expect(parseDoc({ type: "doc" })).toEqual({ ok: true, value: { type: "doc", content: [] } });
  });

  it("rejects unsupported or malformed structure", () => {
    const bad: unknown[] = [
      null,
      "not json",
      { type: "paragraph" },
      { type: "doc", content: "x" },
      { type: "doc", content: [{ type: "codeBlock" }] },
      { type: "doc", content: [{ type: "heading", attrs: { level: 7 } }] },
      { type: "doc", content: [{ type: "heading", attrs: { level: 1.5 } }] },
      { type: "doc", content: [{ type: "paragraph", content: [{ type: "hardBreak" }] }] },
      { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: 5 }] }] },
      { type: "doc", content: [{ type: "bulletList", content: [] }] },
      { type: "doc", content: [{ type: "taskList", content: [{ type: "taskItem", attrs: { checked: "yes" }, content: [{ type: "paragraph" }] }] }] },
      {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "x", marks: [{ type: "strike" }] }] }],
      },
    ];
    for (const input of bad) {
      expect(parseDoc(input)).toMatchObject({
        ok: false,
        error: { code: "validation", field: "content" },
      });
    }
  });

  it("accepts a JSON string and rejects invalid JSON", () => {
    expect(parseDoc('{"type":"doc","content":[]}').ok).toBe(true);
    expect(parseDoc("{nope")).toMatchObject({ ok: false, error: { code: "validation" } });
  });
});

// ---------------------------------------------------------------------------
// Links (R15.6, R15.7)
// ---------------------------------------------------------------------------

describe("links", () => {
  const withLink = (href: unknown) => ({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "go", marks: [{ type: "link", attrs: { href } }] }],
      },
    ],
  });

  it("accepts absolute http(s) URLs", () => {
    for (const url of ["https://example.com", "http://example.com/a?b=c#d"]) {
      expect(isAllowedLinkUrl(url)).toBe(true);
      expect(parseDoc(withLink(url)).ok).toBe(true);
    }
  });

  it("rejects empty, malformed and non-web destinations", () => {
    for (const url of ["", "   ", "example.com", "/relative", "javascript:alert(1)", "data:text/html,x", "ftp://example.com", "https://"]) {
      expect(isAllowedLinkUrl(url)).toBe(false);
      expect(validateLinkUrl(url)).toMatchObject({ ok: false, error: { code: "validation", field: "url" } });
      expect(parseDoc(withLink(url))).toMatchObject({ ok: false, error: { code: "validation" } });
    }
    expect(parseDoc(withLink(undefined)).ok).toBe(false);
  });

  it("can drop invalid links instead of failing, keeping the text", () => {
    const result = parseDoc(withLink("javascript:alert(1)"), { dropInvalidLinks: true });
    expect(result).toEqual({
      ok: true,
      value: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "go" }] }] },
    });
  });

  it("trims the stored destination", () => {
    expect(validateLinkUrl("  https://example.com  ")).toEqual({ ok: true, value: "https://example.com" });
  });
});

// ---------------------------------------------------------------------------
// Checklists (R15.3, R15.4)
// ---------------------------------------------------------------------------

describe("checklists", () => {
  const empty: DocNode = { type: "doc", content: [] };

  it("adds an incomplete item with a trimmed label", () => {
    const result = appendChecklistItem(empty, "  Read chapter 3  ");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(listChecklist(result.value)).toEqual([
      { index: 0, label: "Read chapter 3", completed: false },
    ]);
  });

  it("appends to a trailing checklist and does not mutate the input", () => {
    const first = appendChecklistItem(empty, "one");
    if (!first.ok) throw new Error("setup");
    const snapshot = JSON.stringify(first.value);
    const second = appendChecklistItem(first.value, "two");
    expect(JSON.stringify(first.value)).toBe(snapshot);
    if (!second.ok) throw new Error("setup");
    expect(second.value.content).toHaveLength(1);
    expect(listChecklist(second.value).map((i) => i.label)).toEqual(["one", "two"]);
  });

  it("rejects labels outside 1 to 500 characters after trimming", () => {
    for (const label of ["", "   ", "x".repeat(501)]) {
      expect(appendChecklistItem(empty, label)).toMatchObject({
        ok: false,
        error: { code: "validation", field: "label" },
      });
    }
    expect(appendChecklistItem(empty, "x".repeat(500)).ok).toBe(true);
    expect(appendChecklistItem(empty, `  ${"x".repeat(500)}  `).ok).toBe(true);
  });

  it("sets completion to exactly the requested value, repeatedly", () => {
    let doc = empty;
    for (const label of ["a", "b"]) {
      const next = appendChecklistItem(doc, label);
      if (!next.ok) throw new Error("setup");
      doc = next.value;
    }
    for (const value of [true, true, false, true]) {
      const next = setChecklistItemCompleted(doc, 1, value);
      if (!next.ok) throw new Error("setup");
      expect(listChecklist(next.value).map((i) => i.completed)).toEqual([false, value]);
      doc = next.value;
    }
  });

  it("reports an unknown item", () => {
    for (const index of [-1, 0, 5, 1.5, Number.NaN]) {
      expect(setChecklistItemCompleted(empty, index, true)).toMatchObject({
        ok: false,
        error: { code: "not_found" },
      });
    }
  });

  it("finds checklist items nested in other lists", () => {
    const doc: DocNode = {
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                { type: "paragraph" },
                {
                  type: "taskList",
                  content: [
                    {
                      type: "taskItem",
                      attrs: { checked: true },
                      content: [{ type: "paragraph", content: [{ type: "text", text: "nested" }] }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    expect(listChecklist(doc)).toEqual([{ index: 0, label: "nested", completed: true }]);
  });
});

describe("length", () => {
  it("counts text characters only", () => {
    const parsed = parseDoc({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "abc" }] },
        { type: "paragraph", content: [{ type: "text", text: "de", marks: [{ type: "bold" }] }] },
        { type: "paragraph" },
      ],
    });
    if (!parsed.ok) throw new Error("setup");
    expect(visibleLength(parsed.value)).toBe(5);
    expect(visibleText(parsed.value)).toBe("abc\nde\n");
  });
});
