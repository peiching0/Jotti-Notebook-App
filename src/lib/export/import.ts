/**
 * Markdown / plain-text import parsing (R11.5-R11.8).
 *
 * `markdownToDoc` parses the dialect produced by `./markdown` plus ordinary
 * hand-written Markdown (the subset described in the module docs below) into
 * a canonical `DocNode` (run through `parseDoc`, so the result is always
 * valid or an error - never a document `parseDoc` would reject).
 *
 * The block parser is iterative (a single mutable line cursor), and nested
 * list parsing recurses only on *nesting depth*, which is capped at
 * `MAX_LIST_NESTING_DEPTH`; it never recurses per line or per character, so
 * a huge flat input (one 25 MB line, or a million short lines) cannot
 * overflow the stack.
 */

import {
  isAllowedLinkUrl,
  parseDoc,
  visibleLength,
  MAX_CONTENT_CHARS,
  type BlockNode,
  type DocNode,
  type HeadingNode,
  type ListItemNode,
  type Mark,
  type MarkType,
  type ParagraphNode,
  type TaskItemNode,
  type TextNode,
} from "@/lib/core/doc";
import { type Result, ok, err } from "@/lib/core/result";
import { MAX_IMPORT_BYTES, type ImportFileInput, type ImportedPage } from "./types";

const MAX_LIST_NESTING_DEPTH = 20;
const MAX_TITLE_LENGTH = 100;
const FALLBACK_TITLE = "Imported note";

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

// ---------------------------------------------------------------------------
// Inline parsing
// ---------------------------------------------------------------------------

interface Run {
  text: string;
  marks: Set<MarkType>;
  href: string | null;
}

function newRun(text: string, marks: Set<MarkType>, href: string | null): Run {
  return { text, marks: new Set(marks), href };
}

/** Find the next unescaped occurrence of `token` at or after `from`. */
function findToken(s: string, from: number, token: string): number {
  const last = s.length - token.length;
  let i = from;
  while (i <= last) {
    const c = s[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (s.startsWith(token, i)) return i;
    i++;
  }
  return -1;
}

function hasAnySpecialChar(s: string): boolean {
  return /[\\*_=<>&[\]]/.test(s);
}

function decodeEntity(s: string, i: number): { char: string; next: number } | null {
  const m = /^&(#x[0-9a-fA-F]+|#[0-9]+|lt|amp|gt);/i.exec(s.slice(i, i + 12));
  if (!m) return null;
  const body = m[1].toLowerCase();
  let code: number;
  if (body === "lt") code = 0x3c;
  else if (body === "gt") code = 0x3e;
  else if (body === "amp") code = 0x26;
  else if (body.startsWith("#x")) code = parseInt(body.slice(2), 16);
  else code = parseInt(body.slice(1), 10);
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return null;
  return { char: String.fromCodePoint(code), next: i + m[0].length };
}

/** Parse `s[lo, hi)` into flat text runs, given the marks already active. */
function parseSpan(s: string, lo: number, hi: number, active: Set<MarkType>, href: string | null): Run[] {
  const runs: Run[] = [];
  let buf = "";
  const flush = () => {
    if (buf.length > 0) runs.push(newRun(buf, active, href));
    buf = "";
  };

  let i = lo;
  while (i < hi) {
    const c = s[i];

    if (c === "\\" && i + 1 < hi) {
      buf += s[i + 1];
      i += 2;
      continue;
    }

    if (c === "&") {
      const ent = decodeEntity(s, i);
      if (ent) {
        buf += ent.char;
        i = ent.next;
        continue;
      }
      buf += "&";
      i++;
      continue;
    }

    if (c === "<") {
      const lower = s.slice(i, i + 3).toLowerCase();
      if (lower === "<u>" && !active.has("underline")) {
        const close = findToken(s, i + 3, "</u>");
        if (close !== -1 && close <= hi - 4) {
          flush();
          const inner = new Set(active);
          inner.add("underline");
          runs.push(...parseSpan(s, i + 3, close, inner, href));
          i = close + 4;
          continue;
        }
      }
      const tag = /^<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*)?\/?>/.exec(s.slice(i, hi));
      if (tag) {
        i += tag[0].length;
        continue;
      }
      buf += "<";
      i++;
      continue;
    }

    if (c === "[" && !href) {
      const link = tryParseLink(s, i, hi);
      if (link) {
        flush();
        if (link.href) {
          const inner = new Set(active);
          runs.push(...parseSpan(link.text, 0, link.text.length, inner, link.href));
        } else {
          runs.push(...parseSpan(link.text, 0, link.text.length, active, href));
        }
        i = link.next;
        continue;
      }
    }

    if (c === "*" || c === "_") {
      const isDouble = s[i + 1] === c;
      const token = isDouble ? c + c : c;
      const markType: MarkType = isDouble ? "bold" : "italic";
      if (!active.has(markType)) {
        const close = findToken(s, i + token.length, token);
        if (close !== -1 && close < hi && close + token.length <= hi) {
          const innerText = s.slice(i + token.length, close);
          if (innerText.length > 0 && !/^\s|\s$/.test(innerText)) {
            flush();
            const inner = new Set(active);
            inner.add(markType);
            runs.push(...parseSpan(s, i + token.length, close, inner, href));
            i = close + token.length;
            continue;
          }
        }
      }
      buf += c;
      i++;
      continue;
    }

    if (c === "=" && s[i + 1] === "=" && !active.has("highlight")) {
      const close = findToken(s, i + 2, "==");
      if (close !== -1 && close < hi) {
        const innerText = s.slice(i + 2, close);
        if (innerText.length > 0 && !/^\s|\s$/.test(innerText)) {
          flush();
          const inner = new Set(active);
          inner.add("highlight");
          runs.push(...parseSpan(s, i + 2, close, inner, href));
          i = close + 2;
          continue;
        }
      }
      buf += "=";
      i++;
      continue;
    }

    buf += c;
    i++;
  }
  flush();
  return runs;
}

function tryParseLink(
  s: string,
  i: number,
  hi: number
): { text: string; href: string | null; next: number } | null {
  const close = findToken(s, i + 1, "]");
  if (close === -1 || close >= hi) return null;
  if (s[close + 1] !== "(") return null;

  let destStart = close + 2;
  let dest: string;
  let afterDest: number;
  if (s[destStart] === "<") {
    const end = findToken(s, destStart + 1, ">");
    if (end === -1 || end >= hi) return null;
    dest = s.slice(destStart + 1, end).replace(/\\([\\<>])/g, "$1");
    afterDest = end + 1;
  } else {
    // Scan for the closing `)`, tolerating balanced nested parentheses in
    // the destination (as plain, unescaped Markdown links commonly do).
    let depth = 0;
    let j = destStart;
    let end = -1;
    while (j < hi) {
      const ch = s[j];
      if (ch === "\\" && j + 1 < hi) {
        j += 2;
        continue;
      }
      if (ch === "(") {
        depth++;
        j++;
        continue;
      }
      if (ch === ")") {
        if (depth === 0) {
          end = j;
          break;
        }
        depth--;
        j++;
        continue;
      }
      if (/\s/.test(ch)) {
        end = -1;
        break;
      }
      j++;
    }
    if (end === -1) return null;
    dest = s.slice(destStart, end).replace(/\\([()])/g, "$1");
    afterDest = end;
  }
  if (s[afterDest] !== ")") return null;

  const text = s.slice(i + 1, close);
  const href = isAllowedLinkUrl(dest) ? dest.trim() : null;
  return { text, href, next: afterDest + 1 };
}

/** Plain text of an inline span, stripping all syntax (used for page titles). */
function inlinePlainText(s: string): string {
  return runsToText(parseSpan(s, 0, s.length, new Set(), null));
}

function runsToText(runs: Run[]): string {
  return runs.map((r) => r.text).join("");
}

function runsToTextNodes(runs: Run[]): TextNode[] {
  const nodes: TextNode[] = [];
  for (const run of runs) {
    if (run.text.length === 0) continue;
    const marks: Mark[] = [];
    for (const type of ["bold", "italic", "underline", "highlight"] as const) {
      if (run.marks.has(type)) marks.push({ type });
    }
    if (run.href) marks.push({ type: "link", attrs: { href: run.href } });
    const last = nodes[nodes.length - 1];
    const sig = marks.map((m) => (m.type === "link" ? `link:${m.attrs?.href}` : m.type)).join("|");
    const lastSig = last?.marks?.map((m) => (m.type === "link" ? `link:${m.attrs?.href}` : m.type)).join("|") ?? "";
    if (last && sig === lastSig) {
      last.text += run.text;
    } else {
      const node: TextNode = { type: "text", text: run.text };
      if (marks.length > 0) node.marks = marks;
      nodes.push(node);
    }
  }
  return nodes;
}

function inlineToTextNodes(line: string): TextNode[] {
  if (!hasAnySpecialChar(line)) return line.length > 0 ? [{ type: "text", text: line }] : [];
  return runsToTextNodes(parseSpan(line, 0, line.length, new Set(), null));
}

// ---------------------------------------------------------------------------
// Block parsing
// ---------------------------------------------------------------------------

function isBlank(line: string): boolean {
  return line.length === 0;
}

/** Dedent `line` by `indent` columns of leading spaces/tabs (tab = 4 cols). */
function stripIndent(line: string, indent: number): string | null {
  let i = 0;
  let col = 0;
  while (i < line.length && col < indent) {
    const ch = line[i];
    if (ch === " ") {
      col += 1;
      i += 1;
    } else if (ch === "\t") {
      col += 4 - (col % 4);
      i += 1;
    } else {
      break;
    }
  }
  if (col < indent) {
    return /^[ \t]*$/.test(line) ? "" : null;
  }
  return line.slice(i);
}

function isHr(content: string): boolean {
  return /^ {0,3}(-[ \t]*-[ \t]*-[-\s]*$|\*[ \t]*\*[ \t]*\*[*\s]*$|_[ \t]*_[ \t]*_[_\s]*$)/.test(content);
}

function matchFenceOpen(content: string): { char: string; len: number } | null {
  const m = /^ {0,3}(`{3,}|~{3,})/.exec(content);
  if (!m) return null;
  return { char: m[1][0], len: m[1].length };
}

function matchFenceClose(content: string, fence: { char: string; len: number }): boolean {
  const m = /^ {0,3}([`~]+)\s*$/.exec(content);
  if (!m) return false;
  return m[1][0] === fence.char && m[1].length >= fence.len;
}

function matchHeading(content: string): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | null {
  const m = /^(#{1,6})(?:[ \t]+(.*?)|())[ \t]*$/.exec(content);
  if (!m) return null;
  if (content[m[1].length] !== undefined && content[m[1].length] !== " " && content[m[1].length] !== "\t") {
    return null;
  }
  return { level: m[1].length as 1 | 2 | 3 | 4 | 5 | 6, text: (m[2] ?? "").trim() };
}

interface BulletMatch {
  char: string;
  width: number;
  rest: string;
}

function matchBullet(content: string): BulletMatch | null {
  const c = content[0];
  if (c !== "-" && c !== "*" && c !== "+") return null;
  // `width` is the conventional indent for continuation lines (marker plus
  // one space), even when the item itself has no text after the marker.
  if (content.length === 1) return { char: c, width: 2, rest: "" };
  if (content[1] !== " " && content[1] !== "\t") return null;
  return { char: c, width: 2, rest: content.slice(2) };
}

interface OrderedMatch {
  delim: string;
  width: number;
  rest: string;
  number: number;
}

function matchOrdered(content: string): OrderedMatch | null {
  let i = 0;
  while (i < content.length && i < 9 && content[i] >= "0" && content[i] <= "9") i++;
  if (i === 0) return null;
  const delim = content[i];
  if (delim !== "." && delim !== ")") return null;
  const markerLen = i + 1;
  const number = parseInt(content.slice(0, i), 10);
  if (markerLen === content.length) return { delim, width: markerLen + 1, rest: "", number };
  if (content[markerLen] !== " " && content[markerLen] !== "\t") return null;
  return { delim, width: markerLen + 1, rest: content.slice(markerLen + 1), number };
}

function matchTask(rest: string): { checked: boolean; text: string } | null {
  if (rest.length < 3 || rest[0] !== "[" || rest[2] !== "]") return null;
  const mark = rest[1];
  if (mark !== " " && mark.toLowerCase() !== "x") return null;
  let text = rest.slice(3);
  if (text.length > 0) {
    if (text[0] !== " " && text[0] !== "\t") return null;
    text = text.slice(1);
  }
  return { checked: mark.toLowerCase() === "x", text };
}

function paragraphFromInline(text: string): ParagraphNode {
  const content = inlineToTextNodes(text);
  return content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" };
}

function headingNode(level: 1 | 2 | 3 | 4 | 5 | 6, text: string): HeadingNode {
  const content = inlineToTextNodes(text);
  return content.length > 0 ? { type: "heading", attrs: { level }, content } : { type: "heading", attrs: { level } };
}

function literalParagraph(text: string): ParagraphNode {
  return text.length > 0 ? { type: "paragraph", content: [{ type: "text", text }] } : { type: "paragraph" };
}

class BlockParser {
  private pos = 0;
  constructor(private readonly lines: string[]) {}

  private peekRaw(): string | undefined {
    return this.lines[this.pos];
  }

  parseDocument(): BlockNode[] {
    return this.parseBlocks(0, 0);
  }

  private isStarter(content: string): boolean {
    return (
      isHr(content) ||
      matchFenceOpen(content) !== null ||
      matchHeading(content) !== null ||
      content.startsWith(">") ||
      matchBullet(content) !== null ||
      matchOrdered(content) !== null
    );
  }

  private parseBlocks(indent: number, depth: number): BlockNode[] {
    const blocks: BlockNode[] = [];
    while (this.pos < this.lines.length) {
      const raw = this.peekRaw();
      if (raw === undefined) break;
      if (isBlank(raw)) {
        this.pos++;
        continue;
      }
      const content = stripIndent(raw, indent);
      if (content === null) break;
      if (content.length === 0) {
        this.pos++;
        continue;
      }

      if (isHr(content)) {
        this.pos++;
        continue;
      }

      const fence = matchFenceOpen(content);
      if (fence) {
        this.pos++;
        while (this.pos < this.lines.length) {
          const innerRaw = this.lines[this.pos];
          const inner = stripIndent(innerRaw, indent);
          if (inner === null) break;
          if (matchFenceClose(inner, fence)) {
            this.pos++;
            break;
          }
          if (inner.length > 0) blocks.push(literalParagraph(inner));
          this.pos++;
        }
        continue;
      }

      const heading = matchHeading(content);
      if (heading) {
        blocks.push(headingNode(heading.level, heading.text));
        this.pos++;
        continue;
      }

      if (content.startsWith(">")) {
        while (this.pos < this.lines.length) {
          const c2 = stripIndent(this.lines[this.pos], indent);
          if (c2 === null || !c2.startsWith(">")) break;
          let rest = c2.slice(1);
          if (rest.startsWith(" ")) rest = rest.slice(1);
          if (rest.length > 0) blocks.push(paragraphFromInline(rest));
          this.pos++;
        }
        continue;
      }

      const bullet = matchBullet(content);
      const ordered = !bullet ? matchOrdered(content) : null;
      if (bullet || ordered) {
        blocks.push(this.parseList(indent, depth));
        continue;
      }

      // Paragraph: this line plus lazy-continuation lines (plain text lines
      // that don't start a new block), joined with a single space.
      const paraLines: string[] = [content];
      this.pos++;
      while (this.pos < this.lines.length) {
        const nextRaw = this.lines[this.pos];
        if (isBlank(nextRaw)) break;
        const c2 = stripIndent(nextRaw, indent);
        if (c2 === null || c2.length === 0 || this.isStarter(c2)) break;
        paraLines.push(c2);
        this.pos++;
      }
      blocks.push(paragraphFromInline(paraLines.join(" ")));
    }
    return blocks;
  }

  private parseList(indent: number, depth: number): BlockNode {
    const firstContent = stripIndent(this.lines[this.pos], indent) as string;
    const firstBullet = matchBullet(firstContent);
    const firstOrdered = firstBullet ? null : matchOrdered(firstContent);
    const isTask = firstBullet ? matchTask(firstBullet.rest) !== null : false;
    const bulletChar = firstBullet?.char;
    const delim = firstOrdered?.delim;

    const bulletItems: ListItemNode[] = [];
    const taskItems: TaskItemNode[] = [];

    while (this.pos < this.lines.length) {
      const raw = this.lines[this.pos];
      if (isBlank(raw)) {
        // A list continues across blank lines only if another matching item
        // follows; otherwise the blank line ends it.
        const savedPos = this.pos;
        let lookahead = this.pos;
        while (lookahead < this.lines.length && isBlank(this.lines[lookahead])) lookahead++;
        if (lookahead >= this.lines.length) {
          this.pos = lookahead;
          break;
        }
        const lookContent = stripIndent(this.lines[lookahead], indent);
        if (lookContent === null || !this.sameListKind(lookContent, bulletChar, delim, isTask)) {
          this.pos = savedPos;
          break;
        }
        this.pos = lookahead;
        continue;
      }
      const content = stripIndent(raw, indent);
      if (content === null) break;
      if (!this.sameListKind(content, bulletChar, delim, isTask)) break;

      const b = matchBullet(content);
      const o = !b ? matchOrdered(content) : null;
      let rest: string;
      let width: number;
      let checked = false;
      if (b) {
        const t = matchTask(b.rest);
        rest = t ? t.text : b.rest;
        width = b.width + (t ? 4 : 0);
        checked = t?.checked ?? false;
      } else if (o) {
        rest = o.rest;
        width = o.width;
      } else {
        break;
      }

      this.pos++;
      const firstPara = paragraphFromInline(rest);
      const nextDepth = depth + 1;
      let nested: BlockNode[] = [];
      if (nextDepth <= MAX_LIST_NESTING_DEPTH) {
        nested = this.parseBlocks(indent + width, nextDepth);
      } else {
        // Depth cap reached: flatten anything further-indented into plain
        // paragraphs instead of recursing again.
        nested = this.flattenRemaining(indent + width);
      }
      const itemContent = [firstPara, ...nested] as [ParagraphNode, ...BlockNode[]];

      if (isTask) {
        taskItems.push({ type: "taskItem", attrs: { checked }, content: itemContent });
      } else {
        bulletItems.push({ type: "listItem", content: itemContent });
      }
    }

    if (isTask) return { type: "taskList", content: taskItems };
    if (firstOrdered) return { type: "orderedList", content: bulletItems };
    return { type: "bulletList", content: bulletItems };
  }

  /** True when `content` starts a list item of the same concrete kind. */
  private sameListKind(
    content: string,
    bulletChar: string | undefined,
    delim: string | undefined,
    isTask: boolean
  ): boolean {
    const b = matchBullet(content);
    if (b) {
      if (bulletChar === undefined || b.char !== bulletChar) return false;
      const t = matchTask(b.rest) !== null;
      return t === isTask;
    }
    const o = matchOrdered(content);
    if (o) return delim !== undefined && o.delim === delim && !isTask;
    return false;
  }

  /** Consume everything indented at least `indent` as flat plain-text lines. */
  private flattenRemaining(indent: number): BlockNode[] {
    const blocks: BlockNode[] = [];
    while (this.pos < this.lines.length) {
      if (isBlank(this.lines[this.pos])) {
        this.pos++;
        continue;
      }
      const content = stripIndent(this.lines[this.pos], indent);
      if (content === null) break;
      blocks.push(paragraphFromInline(content));
      this.pos++;
    }
    return blocks;
  }
}

// ---------------------------------------------------------------------------
// Public parsing API
// ---------------------------------------------------------------------------

/** Parse Markdown text (the dialect in ./markdown, and ordinary Markdown). */
export function markdownToDoc(markdown: string): Result<DocNode> {
  try {
    const lines = normalizeNewlines(markdown).split("\n");
    const content = new BlockParser(lines).parseDocument();
    return parseDoc({ type: "doc", content });
  } catch {
    return err("validation", "The file is malformed and could not be read.", "file");
  }
}

/** Every non-blank line becomes a paragraph; blank lines produce nothing. */
export function plainTextToDoc(text: string): DocNode {
  const content: BlockNode[] = [];
  for (const line of normalizeNewlines(text).split("\n")) {
    if (line.length === 0) continue;
    content.push({ type: "paragraph", content: [{ type: "text", text: line }] });
  }
  return { type: "doc", content };
}

// ---------------------------------------------------------------------------
// File-level import
// ---------------------------------------------------------------------------

type FileKind = "markdown" | "text";

function extensionOf(name: string): string {
  const base = name.replace(/^.*[\\/]/, "");
  const idx = base.lastIndexOf(".");
  if (idx <= 0) return "";
  return base.slice(idx).toLowerCase();
}

function detectKind(name: string, type: string): FileKind | null {
  const ext = extensionOf(name);
  const t = type.toLowerCase().trim();
  const typeSaysMd = t === "text/markdown";
  const typeSaysTxt = t === "text/plain";
  const typeIsNeutral = t === "" || t === "application/octet-stream" || t.startsWith("text/");

  if (ext === ".md" || ext === ".markdown") {
    return typeIsNeutral || typeSaysMd || typeSaysTxt ? "markdown" : null;
  }
  if (ext === ".txt") {
    return typeIsNeutral || typeSaysMd || typeSaysTxt ? "text" : null;
  }
  if (ext !== "") {
    // A different, recognizable file extension: a clear conflict.
    return null;
  }
  if (typeSaysMd) return "markdown";
  if (typeSaysTxt) return "text";
  return null;
}

function sanitizeTitle(raw: string, fallback: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  const truncated = cleaned.slice(0, MAX_TITLE_LENGTH).trim();
  return truncated.length > 0 ? truncated : fallback;
}

function titleFromFileName(name: string): string {
  const base = name.replace(/^.*[\\/]/, "");
  const idx = base.lastIndexOf(".");
  const stem = idx > 0 ? base.slice(0, idx) : base;
  return sanitizeTitle(stem, FALLBACK_TITLE);
}

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/;

/** Split Markdown into pages at each top-level `# ` heading (outside fences). */
function splitMarkdownSections(
  text: string
): Array<{ title: string | null; lines: string[] }> {
  const lines = text.split("\n");
  const sections: Array<{ title: string | null; start: number; end: number }> = [];

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let sectionStart = 0;
  let currentTitle: string | null = null;
  let sawAny = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (inFence) {
      if (matchFenceClose(line, { char: fenceChar, len: fenceLen })) inFence = false;
      continue;
    }
    const fence = matchFenceOpen(line);
    if (fence) {
      inFence = true;
      fenceChar = fence.char;
      fenceLen = fence.len;
      continue;
    }

    const h1 = /^#(?!#)[ \t]+(.*?)[ \t]*$/.exec(line);
    if (h1) {
      sections.push({ title: currentTitle, start: sectionStart, end: i });
      sectionStart = i + 1;
      currentTitle = h1[1];
      sawAny = true;
    }
  }
  sections.push({ title: currentTitle, start: sectionStart, end: lines.length });

  if (!sawAny) {
    return [{ title: null, lines }];
  }
  return sections.map((s) => ({ title: s.title, lines: lines.slice(s.start, s.end) }));
}

function isWhitespaceOnly(lines: string[]): boolean {
  return lines.every((l) => l.trim().length === 0);
}

/** Validate, decode and parse an uploaded file into zero or more pages. */
export function parseImport(file: ImportFileInput): Result<ImportedPage[]> {
  try {
    const kind = detectKind(file.name, file.type);
    if (!kind) {
      return err("validation", "Only Markdown and plain-text files are supported.", "file");
    }

    if (file.bytes.length > MAX_IMPORT_BYTES) {
      return err("validation", "Files can be at most 25 megabytes.", "size");
    }
    if (file.bytes.length === 0) {
      return err("validation", "The file is empty.", "file");
    }

    let decoded: string;
    try {
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
      decoded = decoder.decode(file.bytes);
    } catch {
      return err("validation", "The file is malformed and could not be read.", "file");
    }
    if (decoded.charCodeAt(0) === 0xfeff) decoded = decoded.slice(1);
    if (CONTROL_CHARS_RE.test(decoded)) {
      return err("validation", "The file is malformed and could not be read.", "file");
    }

    const text = normalizeNewlines(decoded);
    const fileName = titleFromFileName(file.name);

    const pages: ImportedPage[] = [];

    if (kind === "text") {
      if (isWhitespaceOnly(text.split("\n"))) {
        return err("validation", "The file has no content to import.", "file");
      }
      const doc = plainTextToDoc(text);
      if (visibleLength(doc) > MAX_CONTENT_CHARS) {
        return err("validation", "A page in this file is longer than 100,000 characters.", "file");
      }
      pages.push({ title: fileName, doc });
    } else {
      const sections = splitMarkdownSections(text).filter(
        (s) => s.title !== null || !isWhitespaceOnly(s.lines)
      );
      if (sections.length === 0) {
        return err("validation", "The file has no content to import.", "file");
      }
      for (const section of sections) {
        const parsed = new BlockParser(section.lines).parseDocument();
        const docResult = parseDoc({ type: "doc", content: parsed });
        if (!docResult.ok) {
          return err("validation", "The file is malformed and could not be read.", "file");
        }
        if (visibleLength(docResult.value) > MAX_CONTENT_CHARS) {
          return err("validation", "A page in this file is longer than 100,000 characters.", "file");
        }
        const title =
          section.title !== null ? sanitizeTitle(inlinePlainText(section.title), fileName) : fileName;
        pages.push({ title, doc: docResult.value });
      }
    }

    if (pages.length === 0) {
      return err("validation", "The file has no content to import.", "file");
    }
    return ok(pages);
  } catch {
    return err("validation", "The file is malformed and could not be read.", "file");
  }
}
