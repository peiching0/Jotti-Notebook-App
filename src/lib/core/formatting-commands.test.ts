/**
 * Formatting commands (task 6.9): bold, italic, underline, highlight, link,
 * headings, bulleted and numbered lists, checklists.
 *
 * `PageEditor.tsx` drives these through a live TipTap `Editor`, which needs a
 * browser `document` (TipTap's `Editor` constructor calls
 * `document.createElement`), and no DOM library is installed. So this file
 * tests, in the node environment:
 *
 *   - the content-document model in `doc.ts` (parse, canonicalize, serialize,
 *     link validation, character counter, checklist helpers), and
 *   - the same ProseMirror schema the editor builds (via `getSchema` with the
 *     editor's extension list), driven with the ProseMirror transforms that
 *     TipTap's `toggleBold`, `toggleHeading`, `toggleBulletList`, ... are
 *     built on. The output is fed back through `parseDoc`, so what the
 *     toolbar would produce is checked against what the server accepts.
 *
 * It does not test the toolbar buttons, `isActive` highlighting, or the link
 * form component themselves.
 */
import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { getSchema } from "@tiptap/core";
import CharacterCount from "@tiptap/extension-character-count";
import Highlight from "@tiptap/extension-highlight";
import Link from "@tiptap/extension-link";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import { setBlockType } from "@tiptap/pm/commands";
import type { MarkType, Node as PMNode, NodeType } from "@tiptap/pm/model";
import { liftListItem, wrapInList } from "@tiptap/pm/schema-list";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import {
  CHECKLIST_LABEL_MAX,
  MAX_CONTENT_CHARS,
  appendChecklistItem,
  deserializeDoc,
  emptyDoc,
  formattedChars,
  isAllowedLinkUrl,
  isWithinContentLimit,
  listChecklist,
  parseDoc,
  serializeDoc,
  setChecklistItemCompleted,
  validateLinkUrl,
  visibleLength,
  visibleText,
  type DocNode,
  type Mark,
  type MarkType as DocMarkType,
} from "./doc";

// Feature: student-digital-notebook, Unit tests for each formatting command (task 6.9)
// Validates: Requirements 3.1
// The property-style cases below also touch Property 1 (rich-text round trip,
// R3.5/R3.6) and Property 26 (link URL validity, R15.7).

// ---------------------------------------------------------------------------
// Headless schema and command helpers
// ---------------------------------------------------------------------------

// Mirrors the extension list in components/notes/PageEditor.tsx.
const schema = getSchema([
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    blockquote: false,
    code: false,
    codeBlock: false,
    hardBreak: false,
    horizontalRule: false,
    strike: false,
  }),
  Underline,
  Highlight,
  Link.configure({ autolink: false }),
  TaskList,
  TaskItem.configure({ nested: true }),
  CharacterCount.configure({ limit: MAX_CONTENT_CHARS }),
]);

const markType = (name: DocMarkType): MarkType => schema.marks[name];
const nodeType = (name: string): NodeType => schema.nodes[name];

function stateFor(doc: DocNode, from?: number, to?: number): EditorState {
  const node = schema.nodeFromJSON(doc);
  node.check();
  const base = EditorState.create({ doc: node, schema });
  if (from === undefined) return base;
  return base.apply(base.tr.setSelection(TextSelection.create(node, from, to ?? from)));
}

function run(
  state: EditorState,
  command: (state: EditorState, dispatch?: (tr: Transaction) => void) => boolean
): EditorState {
  let next = state;
  command(state, (tr) => {
    next = state.apply(tr);
  });
  return next;
}

/** The page content as the server would store it. */
function toDoc(state: EditorState): DocNode {
  const parsed = parseDoc(state.doc.toJSON());
  if (!parsed.ok) throw new Error(`editor produced invalid content: ${parsed.error.message}`);
  return parsed.value;
}

/** True when every text character in the selection already has the mark. */
function rangeFullyMarked(state: EditorState, type: MarkType): boolean {
  const { from, to } = state.selection;
  let any = false;
  let all = true;
  state.doc.nodesBetween(from, to, (node) => {
    if (node.isText) {
      any = true;
      if (!type.isInSet(node.marks)) all = false;
    }
  });
  return any && all;
}

/** Same rule as TipTap's `toggleMark`: remove when the whole range has it. */
function toggleMarkCommand(type: MarkType, attrs?: Record<string, unknown>) {
  return (state: EditorState, dispatch?: (tr: Transaction) => void) => {
    const { from, to, empty } = state.selection;
    if (empty) return false;
    if (dispatch) {
      const tr = state.tr;
      if (rangeFullyMarked(state, type)) tr.removeMark(from, to, type);
      else tr.addMark(from, to, type.create(attrs));
      dispatch(tr);
    }
    return true;
  };
}

const setLinkCommand = (href: string) => toggleMarkCommand(markType("link"), { href });
const unsetLinkCommand = (state: EditorState, dispatch?: (tr: Transaction) => void) => {
  const { from, to } = state.selection;
  if (dispatch) dispatch(state.tr.removeMark(from, to, markType("link")));
  return true;
};

/** TipTap `toggleHeading`: a heading of that level goes back to a paragraph. */
function toggleHeading(state: EditorState, level: 1 | 2 | 3): EditorState {
  const parent = state.selection.$from.parent;
  const active = parent.type.name === "heading" && parent.attrs.level === level;
  return run(
    state,
    active ? setBlockType(nodeType("paragraph")) : setBlockType(nodeType("heading"), { level })
  );
}

/** TipTap `toggleBulletList` / `toggleOrderedList` / `toggleTaskList`. */
function toggleList(
  state: EditorState,
  list: "bulletList" | "orderedList" | "taskList"
): EditorState {
  const item = list === "taskList" ? "taskItem" : "listItem";
  let inList = false;
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name === list) inList = true;
  }
  return run(state, inList ? liftListItem(nodeType(item)) : wrapInList(nodeType(list)));
}

const para = (text: string, marks?: Mark[]): DocNode["content"][number] => ({
  type: "paragraph",
  content: [marks ? { type: "text", text, marks } : { type: "text", text }],
});
const docOf = (...content: DocNode["content"]): DocNode => ({ type: "doc", content });

/** Marks per character, e.g. ["", "bold", "bold|italic"]. */
const marksPerChar = (doc: DocNode) => formattedChars(doc).map((c) => c.marks);

// ---------------------------------------------------------------------------
// Inline marks: bold, italic, underline, highlight
// ---------------------------------------------------------------------------

const SIMPLE_MARKS = ["bold", "italic", "underline", "highlight"] as const;

describe.each(SIMPLE_MARKS)("%s command", (name) => {
  it("applies the mark to exactly the selected characters", () => {
    const state = stateFor(docOf(para("hello world")), 1, 6); // "hello"
    const result = toDoc(run(state, toggleMarkCommand(markType(name))));
    expect(result.content[0]).toEqual({
      type: "paragraph",
      content: [
        { type: "text", text: "hello", marks: [{ type: name }] },
        { type: "text", text: " world" },
      ],
    });
    expect(visibleText(result)).toBe("hello world");
  });

  it("removes the mark when the whole selection already has it", () => {
    const state = stateFor(docOf(para("hello", [{ type: name }])), 1, 6);
    const result = toDoc(run(state, toggleMarkCommand(markType(name))));
    expect(result).toEqual(docOf(para("hello")));
  });

  it("does nothing for an empty selection (a cursor)", () => {
    const state = stateFor(docOf(para("hello")), 3);
    expect(toggleMarkCommand(markType(name))(state)).toBe(false);
  });

  it("applies to every selected character, across blocks", () => {
    const state = stateFor(docOf(para("ab"), para("cd")), 1, 7);
    const result = toDoc(run(state, toggleMarkCommand(markType(name))));
    expect(marksPerChar(result)).toEqual([name, name, name, name]);
    expect(visibleText(result)).toBe("ab\ncd");
  });
});

describe("mark commands (property)", () => {
  const op = fc.record({
    mark: fc.constantFrom(...SIMPLE_MARKS),
    a: fc.nat({ max: 30 }),
    b: fc.nat({ max: 30 }),
  });

  it("toggling marks over random ranges matches a per-character model and stays valid", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 30 }),
        fc.array(op, { minLength: 1, maxLength: 12 }),
        (text, ops) => {
          let state = stateFor(docOf(para(text)));
          const n = text.length;
          const model: Set<string>[] = Array.from({ length: n }, () => new Set());

          for (const { mark, a, b } of ops) {
            const lo = Math.min(a % (n + 1), b % (n + 1));
            const hi = Math.max(a % (n + 1), b % (n + 1));
            if (lo === hi) continue;
            state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, lo + 1, hi + 1)));
            state = run(state, toggleMarkCommand(markType(mark)));

            const range = model.slice(lo, hi);
            if (range.every((set) => set.has(mark))) range.forEach((set) => set.delete(mark));
            else range.forEach((set) => set.add(mark));
          }

          const doc = toDoc(state);
          const order: readonly string[] = ["bold", "italic", "underline", "highlight"];
          const expected = model.map((set) => order.filter((m) => set.has(m)).join("|"));
          expect(marksPerChar(doc)).toEqual(expected);
          // Formatting never changes the text itself, and the result is canonical.
          expect(visibleText(doc)).toBe(text);
          expect(parseDoc(doc)).toEqual({ ok: true, value: doc });
        }
      ),
      { numRuns: 100 }
    );
  });

  it("applying then removing a mark restores the original content", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 30 }),
        fc.constantFrom(...SIMPLE_MARKS),
        fc.nat({ max: 29 }),
        fc.nat({ max: 29 }),
        (text, mark, a, b) => {
          const lo = Math.min(a, b) % text.length;
          const hi = Math.max(Math.max(a, b) % text.length, lo) + 1;
          const original = toDoc(stateFor(docOf(para(text))));
          let state = stateFor(original, lo + 1, hi + 1);
          state = run(state, toggleMarkCommand(markType(mark)));
          state = run(state, toggleMarkCommand(markType(mark)));
          expect(toDoc(state)).toEqual(original);
        }
      ),
      { numRuns: 100 }
    );
  });
});

describe("mark canonicalization (parseDoc)", () => {
  it("orders marks canonically and removes duplicates", () => {
    const parsed = parseDoc(
      docOf({
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "x",
            marks: [{ type: "highlight" }, { type: "bold" }, { type: "highlight" }, { type: "italic" }],
          },
        ],
      })
    );
    expect(parsed).toMatchObject({
      ok: true,
      value: { content: [{ content: [{ marks: [{ type: "bold" }, { type: "italic" }, { type: "highlight" }] }] }] },
    });
  });

  it("merges adjacent runs with identical marks and drops empty text", () => {
    const parsed = parseDoc({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "a", marks: [{ type: "bold" }] },
            { type: "text", text: "", marks: [{ type: "italic" }] },
            { type: "text", text: "b", marks: [{ type: "bold" }] },
            { type: "text", text: "c" },
          ],
        },
      ],
    });
    expect(parsed).toEqual({
      ok: true,
      value: docOf({
        type: "paragraph",
        content: [
          { type: "text", text: "ab", marks: [{ type: "bold" }] },
          { type: "text", text: "c" },
        ],
      }),
    });
  });

  it("rejects marks the editor does not support", () => {
    for (const type of ["strike", "code", "subscript"]) {
      const result = parseDoc({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "x", marks: [{ type }] }] }],
      });
      expect(result).toMatchObject({ ok: false, error: { code: "validation", field: "content" } });
    }
  });
});

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

describe("link URL validation (R15.7)", () => {
  it.each([
    "https://example.com",
    "http://example.com/path?q=1#frag",
    "https://sub.example.co.uk:8080/a/b",
    "  https://example.com  ",
  ])("accepts %j and returns it trimmed", (url) => {
    expect(validateLinkUrl(url)).toEqual({ ok: true, value: url.trim() });
    expect(isAllowedLinkUrl(url)).toBe(true);
  });

  it.each([
    "",
    "   ",
    "example.com",
    "www.example.com",
    "/relative/path",
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "data:text/html,<b>x</b>",
    "vbscript:x",
    "ftp://example.com",
    "mailto:a@example.com",
    "file:///etc/passwd",
    "https://",
    "http://",
    "https:// example.com",
  ])("rejects %j", (url) => {
    expect(isAllowedLinkUrl(url)).toBe(false);
    expect(validateLinkUrl(url)).toMatchObject({
      ok: false,
      error: { code: "validation", field: "url" },
    });
  });

  it("accepts any generated web URL and only http(s) URLs with a host", () => {
    fc.assert(
      fc.property(fc.webUrl(), (url) => {
        expect(validateLinkUrl(url)).toEqual({ ok: true, value: url });
      }),
      { numRuns: 100 }
    );
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (raw) => {
        const result = validateLinkUrl(raw);
        if (result.ok) {
          expect(result.value).toBe(raw.trim());
          const url = new URL(result.value);
          expect(["http:", "https:"]).toContain(url.protocol);
          expect(url.host).not.toBe("");
        }
      }),
      { numRuns: 200 }
    );
  });
});

describe("link command", () => {
  const href = "https://example.com/a";

  it("links the selected text and stores only the href", () => {
    const state = stateFor(docOf(para("see docs here")), 5, 9); // "docs"
    const next = run(state, setLinkCommand(href));
    // The editor's link mark carries extra attributes (target, rel, class)...
    const raw = JSON.stringify(next.doc.toJSON());
    expect(raw).toContain(href);
    // ...which the stored form drops.
    expect(toDoc(next)).toEqual(
      docOf({
        type: "paragraph",
        content: [
          { type: "text", text: "see " },
          { type: "text", text: "docs", marks: [{ type: "link", attrs: { href } }] },
          { type: "text", text: " here" },
        ],
      })
    );
  });

  it("replaces an existing link destination rather than stacking links", () => {
    const first = run(stateFor(docOf(para("abc")), 1, 4), setLinkCommand("https://one.example"));
    const reselected = first.apply(first.tr.setSelection(TextSelection.create(first.doc, 1, 4)));
    // Whole range already linked: toggle removes; set a different href after clearing.
    const cleared = run(reselected, unsetLinkCommand);
    const second = run(cleared, setLinkCommand("https://two.example"));
    expect(formattedChars(toDoc(second)).map((c) => c.marks)).toEqual([
      "link:https://two.example",
      "link:https://two.example",
      "link:https://two.example",
    ]);
  });

  it("unlink removes the link but keeps the text and other marks", () => {
    const doc = docOf(
      para("abc", [{ type: "bold" }, { type: "link", attrs: { href } }])
    );
    const state = stateFor(doc, 1, 4);
    const result = toDoc(run(state, unsetLinkCommand));
    expect(result).toEqual(docOf(para("abc", [{ type: "bold" }])));
  });

  it("combines with other marks in canonical order", () => {
    const state = stateFor(docOf(para("abc", [{ type: "highlight" }, { type: "italic" }])), 1, 4);
    const result = toDoc(run(state, setLinkCommand(href)));
    expect(marksPerChar(result)).toEqual(Array(3).fill(`italic|highlight|link:${href}`));
  });
});

describe("links in stored content (R15.7)", () => {
  const withLink = (href: unknown) => ({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "go " },
          { type: "text", text: "there", marks: [{ type: "link", attrs: { href } }] },
        ],
      },
    ],
  });

  it("trims a valid destination", () => {
    const parsed = parseDoc(withLink("  https://example.com  "));
    expect(formattedChars((parsed as { ok: true; value: DocNode }).value).at(-1)?.marks).toBe(
      "link:https://example.com"
    );
  });

  it.each(["javascript:alert(1)", "example.com", "", 42, null, undefined])(
    "strict parsing rejects destination %j",
    (href) => {
      expect(parseDoc(withLink(href))).toMatchObject({
        ok: false,
        error: { code: "validation", field: "content" },
      });
    }
  );

  it.each(["javascript:alert(1)", "example.com", "", 42, null, undefined])(
    "client parsing drops destination %j but keeps the text",
    (href) => {
      const parsed = parseDoc(withLink(href), { dropInvalidLinks: true });
      expect(parsed).toEqual({
        ok: true,
        value: docOf({ type: "paragraph", content: [{ type: "text", text: "go there" }] }),
      });
    }
  );
});

// ---------------------------------------------------------------------------
// Headings
// ---------------------------------------------------------------------------

describe("heading commands", () => {
  it.each([1, 2, 3] as const)("converts a paragraph to heading %i and back", (level) => {
    const state = stateFor(docOf(para("Title")), 2);
    const heading = toggleHeading(state, level);
    expect(toDoc(heading)).toEqual(
      docOf({ type: "heading", attrs: { level }, content: [{ type: "text", text: "Title" }] })
    );
    expect(toDoc(toggleHeading(heading, level))).toEqual(docOf(para("Title")));
  });

  it("switching level keeps the text and marks", () => {
    const state = stateFor(docOf(para("Intro", [{ type: "bold" }])), 2);
    const h2 = toggleHeading(state, 2);
    const h3 = toggleHeading(h2, 3);
    expect(toDoc(h3)).toEqual(
      docOf({
        type: "heading",
        attrs: { level: 3 },
        content: [{ type: "text", text: "Intro", marks: [{ type: "bold" }] }],
      })
    );
  });

  it("only changes the block holding the cursor", () => {
    const state = stateFor(docOf(para("one"), para("two")), 7); // inside "two"
    const result = toDoc(toggleHeading(state, 1));
    expect(result.content.map((b) => b.type)).toEqual(["paragraph", "heading"]);
  });

  it("the document model accepts levels 1-6 and rejects anything else", () => {
    for (const level of [1, 2, 3, 4, 5, 6]) {
      expect(
        parseDoc(docOf({ type: "heading", attrs: { level } as never, content: [{ type: "text", text: "h" }] }))
      ).toMatchObject({ ok: true });
    }
    for (const level of [0, 7, -1, 1.5, "2", null, undefined]) {
      expect(
        parseDoc({ type: "doc", content: [{ type: "heading", attrs: { level }, content: [] }] })
      ).toMatchObject({ ok: false, error: { code: "validation", field: "content" } });
    }
  });

  it("headings count toward visible text and length", () => {
    const doc = docOf({ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Hi" }] });
    expect(visibleText(doc)).toBe("Hi");
    expect(visibleLength(doc)).toBe(2);
    expect(formattedChars(doc)[0].context).toBe("heading1");
  });
});

// ---------------------------------------------------------------------------
// Lists and checklists
// ---------------------------------------------------------------------------

describe("bulleted and numbered list commands", () => {
  it.each(["bulletList", "orderedList"] as const)("%s wraps and unwraps a paragraph", (list) => {
    const state = stateFor(docOf(para("item")), 2);
    const listed = toggleList(state, list);
    expect(toDoc(listed)).toEqual(
      docOf({
        type: list,
        content: [{ type: "listItem", content: [para("item")] }],
      })
    );
    expect(toDoc(toggleList(listed, list))).toEqual(docOf(para("item")));
  });

  it.each(["bulletList", "orderedList"] as const)(
    "%s turns several selected paragraphs into one item each",
    (list) => {
      const state = stateFor(docOf(para("a"), para("b"), para("c")), 1, 8);
      const result = toDoc(toggleList(state, list));
      expect(result.content).toHaveLength(1);
      expect(result.content[0]).toMatchObject({ type: list });
      expect((result.content[0] as { content: unknown[] }).content).toHaveLength(3);
      expect(visibleText(result)).toBe("a\nb\nc");
    }
  );

  it("keeps inline formatting inside list items", () => {
    const state = stateFor(docOf(para("bold item", [{ type: "bold" }])), 2);
    const result = toDoc(toggleList(state, "bulletList"));
    expect(marksPerChar(result)).toEqual(Array(9).fill("bold"));
    expect(formattedChars(result)[0].context).toBe("bulletList>listItem>paragraph");
  });

  it("the document model rejects an empty list or a list item without a paragraph", () => {
    for (const type of ["bulletList", "orderedList"]) {
      expect(parseDoc({ type: "doc", content: [{ type, content: [] }] })).toMatchObject({
        ok: false,
        error: { code: "validation" },
      });
      expect(
        parseDoc({ type: "doc", content: [{ type, content: [{ type: "listItem", content: [] }] }] })
      ).toMatchObject({ ok: false, error: { code: "validation" } });
    }
  });
});

describe("checklist command and helpers (R15.3, R15.4)", () => {
  it("wraps a paragraph in an incomplete checklist item and unwraps it", () => {
    const state = stateFor(docOf(para("buy pens")), 2);
    const listed = toggleList(state, "taskList");
    const doc = toDoc(listed);
    expect(doc).toEqual(
      docOf({
        type: "taskList",
        content: [{ type: "taskItem", attrs: { checked: false }, content: [para("buy pens")] }],
      })
    );
    expect(listChecklist(doc)).toEqual([{ index: 0, label: "buy pens", completed: false }]);
    expect(toDoc(toggleList(listed, "taskList"))).toEqual(docOf(para("buy pens")));
  });

  it("checking an item in the editor matches setChecklistItemCompleted on the model", () => {
    const state = stateFor(docOf(para("one"), para("two")), 1, 7);
    const listed = toggleList(state, "taskList");
    const before = toDoc(listed);
    expect(listChecklist(before).map((e) => e.completed)).toEqual([false, false]);

    // What TipTap's checkbox does: set the item's `checked` attribute.
    let secondPos = -1;
    let seen = 0;
    listed.doc.descendants((node: PMNode, pos: number) => {
      if (node.type.name === "taskItem" && seen++ === 1) secondPos = pos;
    });
    const checked = listed.apply(
      listed.tr.setNodeMarkup(secondPos, undefined, { checked: true })
    );

    const viaModel = setChecklistItemCompleted(before, 1, true);
    expect(viaModel.ok).toBe(true);
    expect(toDoc(checked)).toEqual((viaModel as { ok: true; value: DocNode }).value);
    expect(listChecklist(toDoc(checked)).map((e) => e.completed)).toEqual([false, true]);
  });

  it("appendChecklistItem adds an incomplete trimmed item and joins a trailing checklist", () => {
    const first = appendChecklistItem(docOf(para("intro")), "  first  ");
    expect(first.ok).toBe(true);
    const second = appendChecklistItem((first as { ok: true; value: DocNode }).value, "second");
    const doc = (second as { ok: true; value: DocNode }).value;
    expect(doc.content.map((b) => b.type)).toEqual(["paragraph", "taskList"]);
    expect(listChecklist(doc)).toEqual([
      { index: 0, label: "first", completed: false },
      { index: 1, label: "second", completed: false },
    ]);
    // The editor accepts the result as is.
    expect(() => stateFor(doc)).not.toThrow();
  });

  it("enforces the 1-500 character label limit after trimming", () => {
    const ok = [" a ", "x".repeat(CHECKLIST_LABEL_MAX), `  ${"y".repeat(CHECKLIST_LABEL_MAX)}  `];
    const bad = ["", "   ", "\n\t", "z".repeat(CHECKLIST_LABEL_MAX + 1)];
    for (const label of ok) expect(appendChecklistItem(emptyDoc(), label).ok).toBe(true);
    for (const label of bad) {
      expect(appendChecklistItem(emptyDoc(), label)).toMatchObject({
        ok: false,
        error: { code: "validation", field: "label" },
      });
    }
  });

  it("setChecklistItemCompleted sets the exact value, never mutates, and reports unknown items", () => {
    const base = (appendChecklistItem(emptyDoc(), "x") as { ok: true; value: DocNode }).value;
    const snapshot = structuredClone(base);
    for (const value of [true, true, false, false]) {
      const result = setChecklistItemCompleted(base, 0, value);
      expect(result.ok && listChecklist(result.value)[0].completed).toBe(value);
    }
    expect(base).toEqual(snapshot);
    for (const index of [-1, 1, 1.5, NaN]) {
      expect(setChecklistItemCompleted(base, index, true)).toMatchObject({
        ok: false,
        error: { code: "not_found" },
      });
    }
  });

  it("rejects a non-boolean checked value and defaults a missing one to incomplete", () => {
    const item = (attrs: unknown) => ({
      type: "doc",
      content: [
        {
          type: "taskList",
          content: [{ type: "taskItem", attrs, content: [{ type: "paragraph" }] }],
        },
      ],
    });
    expect(parseDoc(item({ checked: "yes" }))).toMatchObject({ ok: false });
    expect(parseDoc(item(undefined))).toMatchObject({
      ok: true,
      value: { content: [{ content: [{ attrs: { checked: false } }] }] },
    });
  });
});

// ---------------------------------------------------------------------------
// Serializer / deserializer, canonical form and the character counter
// ---------------------------------------------------------------------------

const MARK_NAMES: DocMarkType[] = ["bold", "italic", "underline", "highlight"];
const hrefs = ["https://example.com", "http://example.org/a?b=1"];

const marksArb = fc
  .tuple(fc.subarray(MARK_NAMES), fc.option(fc.constantFrom(...hrefs), { nil: undefined }))
  .map(([names, href]): Mark[] => [
    ...names.map((type): Mark => ({ type })),
    ...(href ? [{ type: "link", attrs: { href } } as Mark] : []),
  ]);

const textArb = fc
  .record({ text: fc.string({ maxLength: 8 }), marks: marksArb })
  .map(({ text, marks }) => (marks.length ? { type: "text", text, marks } : { type: "text", text }));

const inlineArb = fc.array(textArb, { maxLength: 4 });
const paragraphArb = inlineArb.map((content) => ({ type: "paragraph", content }));
const itemArb = (type: string, extra: object = {}) =>
  paragraphArb.map((p) => ({ type, ...extra, content: [p] }));
const listArb = (list: string, item: string, extra?: object) =>
  fc.array(itemArb(item, extra), { minLength: 1, maxLength: 3 }).map((content) => ({ type: list, content }));

const blockArb = fc.oneof(
  paragraphArb,
  fc.record({
    type: fc.constant("heading"),
    attrs: fc.record({ level: fc.constantFrom(1, 2, 3) }),
    content: inlineArb,
  }),
  listArb("bulletList", "listItem"),
  listArb("orderedList", "listItem"),
  fc
    .array(fc.tuple(fc.boolean(), paragraphArb), { minLength: 1, maxLength: 3 })
    .map((items) => ({
      type: "taskList",
      content: items.map(([checked, p]) => ({ type: "taskItem", attrs: { checked }, content: [p] })),
    }))
);

const rawDocArb = fc.array(blockArb, { minLength: 1, maxLength: 5 }).map((content) => ({ type: "doc", content }));

/** Sum of raw text lengths, independent of the model's own counter. */
function rawTextLength(node: unknown): number {
  if (!node || typeof node !== "object") return 0;
  const n = node as { type?: string; text?: string; content?: unknown[] };
  if (n.type === "text") return n.text?.length ?? 0;
  return (n.content ?? []).reduce<number>((sum, child) => sum + rawTextLength(child), 0);
}

describe("content document round trip (R3.5, R3.6)", () => {
  it("parseDoc is idempotent and serialize/deserialize is lossless", () => {
    fc.assert(
      fc.property(rawDocArb, (raw) => {
        const parsed = parseDoc(raw);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parseDoc(parsed.value)).toEqual(parsed);
        expect(deserializeDoc(serializeDoc(parsed.value))).toEqual(parsed);
        expect(parseDoc(JSON.stringify(raw))).toEqual(parsed);
      }),
      { numRuns: 100 }
    );
  });

  it("canonicalization keeps every character and its formatting", () => {
    fc.assert(
      fc.property(rawDocArb, (raw) => {
        const parsed = parseDoc(raw);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(formattedChars(parsed.value)).toEqual(formattedChars(raw as unknown as DocNode));
        expect(visibleLength(parsed.value)).toBe(rawTextLength(raw));
      }),
      { numRuns: 100 }
    );
  });

  it("content the editor holds survives a save and load unchanged", () => {
    fc.assert(
      fc.property(rawDocArb, (raw) => {
        const canonical = parseDoc(raw);
        expect(canonical.ok).toBe(true);
        if (!canonical.ok) return;

        // Load into the editor schema, read back, and store again.
        const node = schema.nodeFromJSON(canonical.value);
        node.check();
        const reread = parseDoc(node.toJSON());
        expect(reread).toEqual(canonical);

        // Through the JSON text that is sent to and stored by the server.
        const stored = deserializeDoc(serializeDoc((reread as { ok: true; value: DocNode }).value));
        expect(stored).toEqual(canonical);
      }),
      { numRuns: 100 }
    );
  });

  it("rejects malformed content with a content-field validation error", () => {
    for (const bad of [
      null,
      42,
      "{oops",
      "[]",
      { type: "paragraph" },
      { type: "doc", content: "x" },
      { type: "doc", content: [{ type: "codeBlock" }] },
      { type: "doc", content: [{ type: "paragraph", content: [{ type: "image" }] }] },
      { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: 5 }] }] },
    ]) {
      expect(parseDoc(bad)).toMatchObject({ ok: false, error: { code: "validation", field: "content" } });
    }
  });

  it("an empty document is valid and empty", () => {
    expect(parseDoc({ type: "doc" })).toEqual({ ok: true, value: emptyDoc() });
    expect(parseDoc('{"type":"doc","content":[{"type":"paragraph"}]}')).toEqual({
      ok: true,
      value: docOf({ type: "paragraph" }),
    });
    expect(visibleLength(emptyDoc())).toBe(0);
  });
});

describe("visible-character counter (R3.7)", () => {
  it("matches the editor's CharacterCount measure for any document", () => {
    fc.assert(
      fc.property(rawDocArb, (raw) => {
        const parsed = parseDoc(raw);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        const node = schema.nodeFromJSON(parsed.value);
        // CharacterCount (mode "textSize") counts this string's length.
        const editorCount = node.textBetween(0, node.content.size, undefined, " ").length;
        expect(visibleLength(parsed.value)).toBe(editorCount);
      }),
      { numRuns: 100 }
    );
  });

  it("does not count marks, block boundaries or list structure", () => {
    const doc = docOf(
      para("ab", [{ type: "bold" }, { type: "link", attrs: { href: "https://example.com" } }]),
      { type: "bulletList", content: [{ type: "listItem", content: [para("cd")] }] },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "e" }] }
    );
    expect(visibleLength(doc)).toBe(5);
  });

  it("accepts exactly the maximum and rejects one more", () => {
    expect(MAX_CONTENT_CHARS).toBe(100_000);
    expect(isWithinContentLimit(docOf(para("a".repeat(MAX_CONTENT_CHARS))))).toBe(true);
    expect(isWithinContentLimit(docOf(para("a".repeat(MAX_CONTENT_CHARS + 1))))).toBe(false);
    // The limit applies to the total across blocks.
    expect(
      isWithinContentLimit(docOf(para("a".repeat(MAX_CONTENT_CHARS - 1)), para("bb")))
    ).toBe(false);
  });

  it("counts characters typed into the editor schema the same way", () => {
    const state = stateFor(docOf(para("abc")), 4);
    const typed = state.apply(state.tr.insertText("de", 4));
    expect(visibleLength(toDoc(typed))).toBe(5);
  });
});
