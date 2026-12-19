/**
 * Markdown export of page content (R11.2, R11.3).
 *
 * Dialect (reversible by `markdownToDoc` in ./import):
 *  - Blocks are separated by one blank line. Headings `#`..`######`, bullet
 *    lists `- `, ordered lists `1. 2. ...`, checklists `- [ ] ` / `- [x] `.
 *    Nested blocks in a list item are indented by the width of the item's
 *    marker (2 for bullets and checklists, 3+ for ordered items).
 *    Two adjacent lists of the same kind alternate the marker character
 *    (`-`/`*`, `.`/`)`) so they stay separate lists.
 *  - Inline marks nest in a fixed canonical order, outermost first:
 *      link `[..](url)` > bold `**..**` > italic `_..._` > underline `<u>..</u>`
 *      > highlight `==..==`.
 *    Italic uses `_..._` (not `*..*`) so combining it with bold is always
 *    unambiguous (`**_word_**`). Import also accepts `*..*` for italic.
 *    Adjacent runs that share an outer mark share one span.
 *  - Escaping: `\ ` * _ [ ] # ~ |` are always backslash-escaped. `<` is written
 *    as `&lt;` (so raw HTML never appears). `&` is escaped when it would start
 *    an entity. `=` is escaped at the edge of a run or next to another `=`.
 *    At the start of a block line `-`, `+`, `>` and the delimiter of a
 *    leading `1.` / `1)` are escaped.
 *  - Whitespace at the edge of a block line or of an emphasis/highlight span
 *    is written as numeric entities (`&#32;`), so trimming and emphasis
 *    flanking rules cannot change the text.
 */

import type { BlockNode, DocNode, TextNode } from "@/lib/core/doc";

const MAX_HEADING_LEVEL = 6;
const WS = /\s/;

// ---------------------------------------------------------------------------
// Inline
// ---------------------------------------------------------------------------

interface Run {
  text: string;
  link: string | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  highlight: boolean;
}

function toRun(node: TextNode): Run {
  const marks = node.marks ?? [];
  const link = marks.find((m) => m.type === "link");
  return {
    text: node.text.replace(/[\r\n]+/g, " "),
    link: link?.attrs?.href ?? null,
    bold: marks.some((m) => m.type === "bold"),
    italic: marks.some((m) => m.type === "italic"),
    underline: marks.some((m) => m.type === "underline"),
    highlight: marks.some((m) => m.type === "highlight"),
  };
}

function sameMarks(a: Run, b: Run): boolean {
  return (
    a.link === b.link &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.highlight === b.highlight
  );
}

function toRuns(content: readonly TextNode[] | undefined): Run[] {
  const runs: Run[] = [];
  for (const node of content ?? []) {
    const run = toRun(node);
    if (run.text.length === 0) continue;
    const last = runs[runs.length - 1];
    if (last && sameMarks(last, run)) last.text += run.text;
    else runs.push(run);
  }
  return runs;
}

const ENTITY_AHEAD = /^&(#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/;

function escapeText(text: string): string {
  let out = "";
  const last = text.length - 1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    switch (c) {
      case "\\":
      case "`":
      case "*":
      case "_":
      case "[":
      case "]":
      case "#":
      case "~":
      case "|":
        out += "\\" + c;
        break;
      case "<":
        out += "&lt;";
        break;
      case "&":
        out += ENTITY_AHEAD.test(text.slice(i, i + 40)) ? "\\&" : "&";
        break;
      case "=":
        out += i === 0 || i === last || text[i - 1] === "=" || text[i + 1] === "=" ? "\\=" : "=";
        break;
      default:
        out += c;
    }
  }
  return out;
}

function entities(ws: string): string {
  let out = "";
  for (const ch of ws) out += `&#${ch.codePointAt(0)};`;
  return out;
}

/** Write whitespace at both ends of `s` as numeric entities. */
function encodeEdges(s: string): string {
  let start = 0;
  while (start < s.length && WS.test(s[start])) start++;
  if (start === s.length) return entities(s);
  let end = s.length;
  while (end > start && WS.test(s[end - 1])) end--;
  return entities(s.slice(0, start)) + s.slice(start, end) + entities(s.slice(end));
}

function linkDestination(href: string): string {
  if (href.length > 0 && !/[\s<>()\\\u0000-\u001f]/.test(href)) return href;
  const escaped = href
    .replace(/\n/g, "%0A")
    .replace(/\r/g, "%0D")
    .replace(/[\\<>]/g, (c) => "\\" + c);
  return `<${escaped}>`;
}

function markKey(run: Run, level: number): string | null {
  switch (level) {
    case 0:
      return run.link;
    case 1:
      return run.bold ? "b" : null;
    case 2:
      return run.italic ? "i" : null;
    case 3:
      return run.underline ? "u" : null;
    default:
      return run.highlight ? "h" : null;
  }
}

function wrap(level: number, key: string, inner: string): string {
  switch (level) {
    case 0:
      return `[${inner}](${linkDestination(key)})`;
    case 1:
      return `**${encodeEdges(inner)}**`;
    case 2:
      // Underscore (not `*`) avoids any ambiguity with bold's `**` when the
      // two are combined, e.g. `**_word_**` for bold+italic.
      return `_${encodeEdges(inner)}_`;
    case 3:
      return `<u>${inner}</u>`;
    default:
      return `==${encodeEdges(inner)}==`;
  }
}

function renderRuns(runs: Run[], level: number): string {
  if (level === 5) return runs.map((r) => escapeText(r.text)).join("");
  let out = "";
  let i = 0;
  while (i < runs.length) {
    const key = markKey(runs[i], level);
    let j = i + 1;
    while (j < runs.length && markKey(runs[j], level) === key) j++;
    const inner = renderRuns(runs.slice(i, j), level + 1);
    out += key === null ? inner : wrap(level, key, inner);
    i = j;
  }
  return out;
}

function renderInline(content: readonly TextNode[] | undefined): string {
  return encodeEdges(renderRuns(toRuns(content), 0));
}

/** Escape characters that would turn a line into block syntax. */
function escapeLineStart(line: string): string {
  if (/^[-+>]/.test(line)) return "\\" + line;
  const m = /^(\d{1,9})([.)])/.exec(line);
  if (m) return m[1] + "\\" + line.slice(m[1].length);
  return line;
}

function hasText(content: readonly TextNode[] | undefined): boolean {
  return (content ?? []).some((t) => t.text.length > 0);
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

type ChunkKind = "text" | "bullet" | "ordered" | "task";

interface Chunk {
  kind: ChunkKind;
  /** 0 or 1: marker variant, alternated between adjacent lists of one kind. */
  variant: number;
  lines: string[];
}

function blockHasText(block: BlockNode): boolean {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return hasText(block.content);
    default:
      return block.content.some((item) => itemHasText(item.content));
  }
}

function itemHasText(content: readonly BlockNode[]): boolean {
  return content.some(blockHasText);
}

function indentLines(lines: string[], width: number): string[] {
  const pad = " ".repeat(width);
  return lines.map((l) => (l.length === 0 ? l : pad + l));
}

function renderBlocks(blocks: readonly BlockNode[], shift: number): Chunk[] {
  const chunks: Chunk[] = [];
  for (const block of blocks) {
    if (!blockHasText(block)) continue;
    const prev = chunks[chunks.length - 1];

    if (block.type === "paragraph") {
      chunks.push({
        kind: "text",
        variant: 0,
        lines: [escapeLineStart(renderInline(block.content))],
      });
    } else if (block.type === "heading") {
      const level = Math.min(MAX_HEADING_LEVEL, block.attrs.level + shift);
      chunks.push({
        kind: "text",
        variant: 0,
        lines: [`${"#".repeat(level)} ${renderInline(block.content)}`],
      });
    } else {
      const kind: ChunkKind =
        block.type === "bulletList" ? "bullet" : block.type === "orderedList" ? "ordered" : "task";
      const variant = prev && prev.kind === kind ? 1 - prev.variant : 0;
      const lines: string[] = [];
      let number = 0;
      for (const item of block.content) {
        if (!itemHasText(item.content)) continue;
        number++;
        let marker: string;
        if (kind === "ordered") marker = `${number}${variant === 0 ? "." : ")"}`;
        else marker = variant === 0 ? "-" : "*";
        if (item.type === "taskItem") marker += item.attrs.checked ? " [x]" : " [ ]";

        const [first, ...rest] = item.content;
        const text = hasText(first.content) ? renderInline(first.content) : "";
        const head = text.length > 0 ? `${marker} ${escapeLineStart(text)}` : marker;
        // The column where continuation/nested content must be indented to:
        // the width of the marker plus the single space that follows it.
        const indent = marker.length + 1;
        lines.push(head);

        const nested = renderBlocks(rest, shift);
        for (const chunk of nested) {
          lines.push("", ...indentLines(chunk.lines, indent));
        }
      }
      chunks.push({ kind, variant, lines });
    }
  }
  return chunks;
}

function renderDoc(doc: DocNode, shift: number): string {
  const chunks = renderBlocks(doc.content, shift);
  if (chunks.length === 0) return "";
  return chunks.map((c) => c.lines.join("\n")).join("\n\n") + "\n";
}

/** Markdown for one page body. "" for an empty document. */
export function docToMarkdown(doc: DocNode): string {
  return renderDoc(doc, 0);
}

/**
 * A page as Markdown: a heading line at `headingLevel` (clamped to 1-6) with
 * the title, a blank line, then the body. Headings inside the body are moved
 * down by `headingLevel` levels (capped at 6).
 */
export function pageToMarkdown(title: string, doc: DocNode, headingLevel: number): string {
  const level = Math.min(
    MAX_HEADING_LEVEL,
    Math.max(1, Number.isFinite(headingLevel) ? Math.trunc(headingLevel) : 1)
  );
  const cleanTitle = title.replace(/[\r\n]+/g, " ");
  const head = `${"#".repeat(level)} ${encodeEdges(escapeText(cleanTitle))}`.trimEnd();
  const body = renderDoc(doc, level);
  return body.length === 0 ? `${head}\n` : `${head}\n\n${body}`;
}
