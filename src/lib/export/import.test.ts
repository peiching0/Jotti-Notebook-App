import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { formattedChars, parseDoc, visibleText, type BlockNode, type DocNode } from "@/lib/core/doc";
import { pageToMarkdown } from "./markdown";
import { markdownToDoc, parseImport, plainTextToDoc } from "./import";
import { MAX_IMPORT_BYTES, type ImportFileInput } from "./types";

function toBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function file(name: string, type: string, text: string): ImportFileInput {
  return { name, type, bytes: toBytes(text) };
}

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

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/** A line of a plain-text file: arbitrary printable-ish text, or blank. */
const lineTextArb = fc.oneof(
  fc.string({ minLength: 1, maxLength: 20 }).filter((s) => !/[\r\n]/.test(s)),
  fc.constantFrom("  leading spaces", "# looks like heading", "- looks like bullet", "héllo 😀日本語", "***")
);
const maybeBlankLineArb = fc.oneof({ weight: 3, arbitrary: lineTextArb }, { weight: 1, arbitrary: fc.constant("") });
const plainFileLinesArb = fc.array(maybeBlankLineArb, { minLength: 0, maxLength: 12 });

const simpleParagraphArb: fc.Arbitrary<BlockNode> = fc
  .string({ minLength: 1, maxLength: 15 })
  .filter((s) => !/[\r\n]/.test(s) && s.trim().length > 0)
  .map((text) => ({ type: "paragraph", content: [{ type: "text", text }] }));

const titleArb = fc
  .string({ minLength: 1, maxLength: 20 })
  .filter((s) => !/[\r\n#]/.test(s) && s.trim().length > 0)
  .map((s) => s.trim());

/** Pages separated by `# Title` headings, for the Markdown multi-page test. */
const multiPageArb = fc.array(fc.tuple(titleArb, fc.array(simpleParagraphArb, { minLength: 1, maxLength: 3 })), {
  minLength: 1,
  maxLength: 4,
});

// ---------------------------------------------------------------------------
// Property 19: Plain-text/Markdown import round-trip
// ---------------------------------------------------------------------------

// Feature: student-digital-notebook, Property 19: Plain-text/Markdown import round-trip
// Validates: Requirements 11.5
describe("Property 19: Plain-text/Markdown import round-trip", () => {
  it("imports a .txt file as exactly one page with the non-blank lines in order", () => {
    fc.assert(
      fc.property(plainFileLinesArb, (lines) => {
        const text = lines.join("\n");
        if (text.trim().length === 0) return; // whitespace-only files are rejected, not this property
        const result = parseImport(file("notes.txt", "text/plain", text));
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value).toHaveLength(1);
        const expected = lines.filter((l) => l.length > 0).join("\n");
        expect(visibleText(result.value[0].doc)).toBe(expected);
      })
    );
  });

  it("imports a multi-page Markdown file produced by docToMarkdown with matching titles and text", () => {
    fc.assert(
      fc.property(multiPageArb, (pages) => {
        const markdown = pages
          .map(([title, blocks]) => {
            const doc: DocNode = { type: "doc", content: blocks };
            const canonical = parseDoc(doc);
            if (!canonical.ok) throw new Error("unexpected invalid doc in generator");
            return pageToMarkdown(title, canonical.value, 1);
          })
          .join("\n");

        const result = parseImport(file("export.md", "text/markdown", markdown));
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value).toHaveLength(pages.length);

        result.value.forEach((imported, i) => {
          const [title, blocks] = pages[i];
          expect(imported.title).toBe(title.slice(0, 100).trim());
          const sourceDoc = parseDoc({ type: "doc", content: blocks });
          if (!sourceDoc.ok) throw new Error("unexpected invalid doc");
          expect(flattenBlocks(imported.doc)).toEqual(flattenBlocks(sourceDoc.value));
        });
      })
    );
  });

  it("imports identically with a UTF-8 BOM and with CRLF line endings", () => {
    fc.assert(
      fc.property(plainFileLinesArb, (lines) => {
        const text = lines.join("\n");
        if (text.trim().length === 0) return;
        const base = parseImport(file("notes.txt", "text/plain", text));
        expect(base.ok).toBe(true);

        const withBom = parseImport({ name: "notes.txt", type: "text/plain", bytes: toBytes("\uFEFF" + text) });
        const withCrlf = parseImport(file("notes.txt", "text/plain", lines.join("\r\n")));
        expect(withBom.ok).toBe(true);
        expect(withCrlf.ok).toBe(true);
        if (!base.ok || !withBom.ok || !withCrlf.ok) return;
        expect(visibleText(withBom.value[0].doc)).toBe(visibleText(base.value[0].doc));
        expect(visibleText(withCrlf.value[0].doc)).toBe(visibleText(base.value[0].doc));
      })
    );
  });
});

// ---------------------------------------------------------------------------
// Unit tests: malformed / unsupported files (R11.6-R11.8)
// ---------------------------------------------------------------------------

describe("parseImport: unsupported file types", () => {
  it.each([
    ["report.pdf", "application/pdf"],
    ["essay.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["photo.png", "image/png"],
    ["noext", "application/pdf"],
  ])("rejects %s (%s)", (name, type) => {
    const result = parseImport(file(name, type, "hello world"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toBe("Only Markdown and plain-text files are supported.");
  });

  it("rejects a .md file whose reported type is a clearly different format", () => {
    const result = parseImport(file("notes.md", "application/pdf", "# hello"));
    expect(result.ok).toBe(false);
  });

  it("accepts a .md file with an empty or neutral reported type", () => {
    expect(parseImport(file("notes.md", "", "# hello")).ok).toBe(true);
    expect(parseImport(file("notes.md", "application/octet-stream", "# hello")).ok).toBe(true);
  });
});

describe("parseImport: size limits", () => {
  it("accepts exactly 25 MB and rejects 25 MB + 1 byte, checked before decoding", () => {
    // Many small Markdown pages (each well under the 100,000-char page
    // limit) summing to exactly MAX_IMPORT_BYTES, so this tests the byte
    // size gate rather than the per-page content limit.
    const unit = "# P\n\nx\n\n"; // 8 bytes
    const repeats = Math.floor(MAX_IMPORT_BYTES / unit.length);
    let padded = unit.repeat(repeats);
    padded += "\n".repeat(MAX_IMPORT_BYTES - padded.length);
    expect(padded.length).toBe(MAX_IMPORT_BYTES);

    const ok = parseImport(file("big.md", "text/markdown", padded));
    expect(ok.ok).toBe(true);

    const tooBig = parseImport(file("big.md", "text/markdown", padded + "z"));
    expect(tooBig.ok).toBe(false);
    if (tooBig.ok) return;
    expect(tooBig.error.message).toBe("Files can be at most 25 megabytes.");

    // Invalid UTF-8 would also fail to decode, but size must be rejected first.
    const invalidUtf8TooBig = new Uint8Array(MAX_IMPORT_BYTES + 1).fill(0xff);
    const result = parseImport({ name: "big.txt", type: "text/plain", bytes: invalidUtf8TooBig });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toBe("Files can be at most 25 megabytes.");
  });

  it("rejects an empty file", () => {
    const result = parseImport({ name: "empty.txt", type: "text/plain", bytes: new Uint8Array(0) });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toBe("The file is empty.");
  });
});

describe("parseImport: malformed content", () => {
  it("rejects invalid UTF-8 byte sequences", () => {
    const bytes1 = new Uint8Array([0xc3, 0x28]);
    const bytes2 = new Uint8Array([0xff, 0xff]);
    for (const bytes of [bytes1, bytes2]) {
      const result = parseImport({ name: "notes.txt", type: "text/plain", bytes });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error.message).toBe("The file is malformed and could not be read.");
    }
  });

  it("rejects a NUL byte anywhere in the content", () => {
    const result = parseImport(file("notes.txt", "text/plain", "hello\u0000world"));
    expect(result.ok).toBe(false);
  });

  it("rejects other disallowed control characters", () => {
    const result = parseImport(file("notes.txt", "text/plain", "hello\u0001world"));
    expect(result.ok).toBe(false);
  });

  it("allows tab, newline, carriage return and form feed", () => {
    const result = parseImport(file("notes.txt", "text/plain", "a\tb\nc\rd\fe"));
    expect(result.ok).toBe(true);
  });

  it("rejects a whitespace-only file", () => {
    const result = parseImport(file("notes.txt", "text/plain", "   \n\n   \n"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toBe("The file has no content to import.");
  });

  it("rejects a page longer than 100,000 characters and never returns a partial list", () => {
    const result = parseImport(file("notes.txt", "text/plain", "a".repeat(100_001)));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toBe("A page in this file is longer than 100,000 characters.");
  });
});

describe("parseImport: Markdown structure", () => {
  it("splits preface text plus two H1 sections into three pages with the right titles", () => {
    const md = "Some preface text.\n\n# First\n\nBody one.\n\n# Second\n\nBody two.\n";
    const result = parseImport(file("doc.md", "text/markdown", md));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(3);
    expect(result.value[0].title).toBe("doc");
    expect(result.value[1].title).toBe("First");
    expect(result.value[2].title).toBe("Second");
    expect(visibleText(result.value[0].doc)).toBe("Some preface text.");
    expect(visibleText(result.value[1].doc)).toBe("Body one.");
    expect(visibleText(result.value[2].doc)).toBe("Body two.");
  });

  it("uses the file name when there is no H1", () => {
    const md = "Just a paragraph.\n";
    const result = parseImport(file("my-notes.md", "text/markdown", md));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(1);
    expect(result.value[0].title).toBe("my-notes");
  });

  it("truncates a title longer than 100 characters", () => {
    const longTitle = "x".repeat(150);
    const md = `# ${longTitle}\n\nbody\n`;
    const result = parseImport(file("doc.md", "text/markdown", md));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0].title).toHaveLength(100);
  });

  it("creates an empty page for an H1 with no following content", () => {
    const md = "# Only title\n";
    const result = parseImport(file("doc.md", "text/markdown", md));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(1);
    expect(result.value[0].title).toBe("Only title");
    expect(visibleText(result.value[0].doc)).toBe("");
  });

  it("parses bullet, ordered and task lists, including nesting", () => {
    const md = [
      "- one",
      "  - nested one",
      "- two",
      "",
      "1. first",
      "2. second",
      "",
      "- [ ] todo",
      "- [x] done",
      "",
    ].join("\n");
    const result = markdownToDoc(md);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const types = result.value.content.map((b) => b.type);
    expect(types).toEqual(["bulletList", "orderedList", "taskList"]);
  });

  it("keeps the text of links with disallowed schemes but drops the link mark", () => {
    const cases = ["[click](javascript:alert(1))", "[click](/relative/path)", "[click](data:text/plain,hi)"];
    for (const md of cases) {
      const result = markdownToDoc(md);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(visibleText(result.value)).toBe("click");
      const chars = formattedChars(result.value);
      expect(chars.every((c) => !c.marks.includes("link"))).toBe(true);
    }
  });

  it("does not throw on deep nesting or a very long single line", () => {
    const deep = Array.from({ length: 40 }, (_, i) => "  ".repeat(i) + "- level").join("\n");
    expect(() => markdownToDoc(deep)).not.toThrow();
    expect(markdownToDoc(deep).ok).toBe(true);

    const longLine = "a".repeat(2_000_000);
    expect(() => markdownToDoc(longLine)).not.toThrow();
    const result = markdownToDoc(longLine);
    expect(result.ok).toBe(true);
    if (result.ok) expect(visibleText(result.value)).toBe(longLine);
  });

  it("never returns a partial list on error (zero-content file)", () => {
    const result = parseImport(file("doc.md", "text/markdown", "   \n\n\n"));
    expect(result.ok).toBe(false);
  });
});

describe("plainTextToDoc", () => {
  it("keeps leading spaces and treats only truly empty lines as separators", () => {
    const doc = plainTextToDoc("  hi\n\nsecond line\n");
    expect(doc.content).toHaveLength(2);
    expect(visibleText(doc)).toBe("  hi\nsecond line");
  });
});
