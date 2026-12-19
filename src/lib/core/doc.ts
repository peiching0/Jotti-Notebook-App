/**
 * Page content document model.
 *
 * Page content is a ProseMirror-style JSON tree, using the node and mark names
 * of the TipTap editor so the editor's JSON is stored as-is:
 *
 *   doc
 *   └ block*: paragraph | heading(level) | bulletList | orderedList | taskList
 *       list items (listItem / taskItem(checked)) hold `paragraph block*`
 *       inline: text with marks bold | italic | underline | highlight | link(href)
 *
 * `parseDoc` validates untrusted JSON (from the database or the browser) and
 * returns a canonical form: unknown attributes are dropped, marks are ordered
 * and de-duplicated, adjacent text with identical marks is merged, and empty
 * text is removed. Canonicalization never changes the visible text or the
 * formatting of any character, and it is idempotent, which is what makes the
 * save/load round trip lossless (R3.5, R3.6).
 *
 * Requirements: 3.1, 3.5, 3.6, 3.7, 15.3, 15.5, 15.6, 15.7.
 */

import { type Result, ok, err } from "./result";
import { isValidUrl } from "./validation";

/** R3.7: maximum visible characters in one page. */
export const MAX_CONTENT_CHARS = 100_000;

/** R15.3: checklist item label length (trimmed). */
export const CHECKLIST_LABEL_MIN = 1;
export const CHECKLIST_LABEL_MAX = 500;

export type MarkType = "bold" | "italic" | "underline" | "highlight" | "link";

export interface Mark {
  type: MarkType;
  attrs?: { href: string };
}

export interface TextNode {
  type: "text";
  text: string;
  marks?: Mark[];
}

export interface ParagraphNode {
  type: "paragraph";
  content?: TextNode[];
}

export interface HeadingNode {
  type: "heading";
  attrs: { level: 1 | 2 | 3 | 4 | 5 | 6 };
  content?: TextNode[];
}

export interface ListItemNode {
  type: "listItem";
  content: [ParagraphNode, ...BlockNode[]];
}

export interface TaskItemNode {
  type: "taskItem";
  attrs: { checked: boolean };
  content: [ParagraphNode, ...BlockNode[]];
}

export interface BulletListNode {
  type: "bulletList";
  content: ListItemNode[];
}

export interface OrderedListNode {
  type: "orderedList";
  content: ListItemNode[];
}

export interface TaskListNode {
  type: "taskList";
  content: TaskItemNode[];
}

export type BlockNode =
  | ParagraphNode
  | HeadingNode
  | BulletListNode
  | OrderedListNode
  | TaskListNode;

export interface DocNode {
  type: "doc";
  content: BlockNode[];
}

export function emptyDoc(): DocNode {
  return { type: "doc", content: [] };
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

/**
 * A link destination is accepted when it is a syntactically valid absolute
 * URL with a host and an http(s) scheme. Anything else (javascript:, data:,
 * relative paths, empty values) is rejected.
 */
export function isAllowedLinkUrl(value: string): boolean {
  if (!isValidUrl(value)) return false;
  try {
    const { protocol } = new URL(value.trim());
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** R15.7: validate a link destination; returns the trimmed URL. */
export function validateLinkUrl(raw: string): Result<string> {
  const trimmed = raw.trim();
  if (!isAllowedLinkUrl(trimmed)) {
    return err(
      "validation",
      "Enter a valid web address, such as https://example.com.",
      "url"
    );
  }
  return ok(trimmed);
}

// ---------------------------------------------------------------------------
// Parsing / canonicalization
// ---------------------------------------------------------------------------

export interface ParseOptions {
  /**
   * Remove link marks whose destination is not allowed instead of rejecting
   * the document. Used on the client so a pasted bad link cannot block saving;
   * the server parses strictly.
   */
  dropInvalidLinks?: boolean;
}

const MARK_ORDER: MarkType[] = ["bold", "italic", "underline", "highlight", "link"];

type Json = unknown;

function isRecord(value: Json): value is Record<string, Json> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid<T>(path: string, reason: string): Result<T> {
  return err("validation", `Invalid page content at ${path}: ${reason}.`, "content");
}

function parseMarks(
  raw: Json,
  path: string,
  options: ParseOptions
): Result<Mark[]> {
  if (raw === undefined) return ok([]);
  if (!Array.isArray(raw)) return invalid(path, "marks must be a list");

  const byType = new Map<MarkType, Mark>();
  for (const [i, entry] of raw.entries()) {
    const here = `${path}[${i}]`;
    if (!isRecord(entry) || typeof entry.type !== "string") {
      return invalid(here, "mark must have a type");
    }
    const type = entry.type as MarkType;
    if (!MARK_ORDER.includes(type)) return invalid(here, `unsupported mark "${entry.type}"`);
    if (byType.has(type)) continue;

    if (type === "link") {
      const href = isRecord(entry.attrs) ? entry.attrs.href : undefined;
      if (typeof href !== "string" || !isAllowedLinkUrl(href)) {
        if (options.dropInvalidLinks) continue;
        return invalid(here, "link destination is not a valid web address");
      }
      byType.set(type, { type, attrs: { href: href.trim() } });
    } else {
      byType.set(type, { type });
    }
  }
  return ok(MARK_ORDER.flatMap((type) => byType.get(type) ?? []));
}

function markSignature(marks: readonly Mark[] | undefined): string {
  if (!marks || marks.length === 0) return "";
  return marks.map((m) => (m.type === "link" ? `link:${m.attrs?.href}` : m.type)).join("|");
}

function parseInline(
  raw: Json,
  path: string,
  options: ParseOptions
): Result<TextNode[] | undefined> {
  if (raw === undefined) return ok(undefined);
  if (!Array.isArray(raw)) return invalid(path, "content must be a list");

  const merged: TextNode[] = [];
  for (const [i, node] of raw.entries()) {
    const here = `${path}[${i}]`;
    if (!isRecord(node) || node.type !== "text") {
      return invalid(here, "only text is allowed here");
    }
    if (typeof node.text !== "string") return invalid(here, "text must be a string");

    const marks = parseMarks(node.marks, `${here}.marks`, options);
    if (!marks.ok) return marks;
    if (node.text.length === 0) continue;

    const last = merged[merged.length - 1];
    if (last && markSignature(last.marks) === markSignature(marks.value)) {
      last.text += node.text;
    } else {
      const text: TextNode = { type: "text", text: node.text };
      if (marks.value.length > 0) text.marks = marks.value;
      merged.push(text);
    }
  }
  return ok(merged.length > 0 ? merged : undefined);
}

function parseParagraph(
  raw: Json,
  path: string,
  options: ParseOptions
): Result<ParagraphNode> {
  if (!isRecord(raw) || raw.type !== "paragraph") {
    return invalid(path, "expected a paragraph");
  }
  const content = parseInline(raw.content, `${path}.content`, options);
  if (!content.ok) return content;
  return ok(content.value ? { type: "paragraph", content: content.value } : { type: "paragraph" });
}

function parseItemContent(
  raw: Json,
  path: string,
  options: ParseOptions
): Result<[ParagraphNode, ...BlockNode[]]> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return invalid(path, "list item must contain a paragraph");
  }
  const first = parseParagraph(raw[0], `${path}[0]`, options);
  if (!first.ok) return first;
  const rest = parseBlocks(raw.slice(1), path, options, 1);
  if (!rest.ok) return rest;
  return ok([first.value, ...rest.value]);
}

function parseBlock(raw: Json, path: string, options: ParseOptions): Result<BlockNode> {
  if (!isRecord(raw) || typeof raw.type !== "string") {
    return invalid(path, "block must have a type");
  }

  switch (raw.type) {
    case "paragraph":
      return parseParagraph(raw, path, options);

    case "heading": {
      const level = isRecord(raw.attrs) ? raw.attrs.level : undefined;
      if (typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > 6) {
        return invalid(path, "heading level must be 1 to 6");
      }
      const content = parseInline(raw.content, `${path}.content`, options);
      if (!content.ok) return content;
      const node: HeadingNode = {
        type: "heading",
        attrs: { level: level as HeadingNode["attrs"]["level"] },
      };
      if (content.value) node.content = content.value;
      return ok(node);
    }

    case "bulletList":
    case "orderedList": {
      if (!Array.isArray(raw.content) || raw.content.length === 0) {
        return invalid(path, "list must contain items");
      }
      const items: ListItemNode[] = [];
      for (const [i, item] of raw.content.entries()) {
        const here = `${path}.content[${i}]`;
        if (!isRecord(item) || item.type !== "listItem") {
          return invalid(here, "expected a list item");
        }
        const content = parseItemContent(item.content, `${here}.content`, options);
        if (!content.ok) return content;
        items.push({ type: "listItem", content: content.value });
      }
      return ok({ type: raw.type, content: items } as BulletListNode | OrderedListNode);
    }

    case "taskList": {
      if (!Array.isArray(raw.content) || raw.content.length === 0) {
        return invalid(path, "checklist must contain items");
      }
      const items: TaskItemNode[] = [];
      for (const [i, item] of raw.content.entries()) {
        const here = `${path}.content[${i}]`;
        if (!isRecord(item) || item.type !== "taskItem") {
          return invalid(here, "expected a checklist item");
        }
        const checked = isRecord(item.attrs) ? item.attrs.checked : false;
        if (typeof checked !== "boolean") {
          return invalid(here, "checked must be true or false");
        }
        const content = parseItemContent(item.content, `${here}.content`, options);
        if (!content.ok) return content;
        items.push({ type: "taskItem", attrs: { checked }, content: content.value });
      }
      return ok({ type: "taskList", content: items });
    }

    default:
      return invalid(path, `unsupported block "${raw.type}"`);
  }
}

function parseBlocks(
  raw: Json[],
  path: string,
  options: ParseOptions,
  offset = 0
): Result<BlockNode[]> {
  const blocks: BlockNode[] = [];
  for (const [i, entry] of raw.entries()) {
    const block = parseBlock(entry, `${path}[${i + offset}]`, options);
    if (!block.ok) return block;
    blocks.push(block.value);
  }
  return ok(blocks);
}

/**
 * Validate and canonicalize page content. Accepts a parsed object or a JSON
 * string. Idempotent: `parseDoc(parseDoc(x))` equals `parseDoc(x)`.
 */
export function parseDoc(input: unknown, options: ParseOptions = {}): Result<DocNode> {
  let raw = input;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return err("validation", "Page content is not valid JSON.", "content");
    }
  }
  if (!isRecord(raw) || raw.type !== "doc") {
    return invalid("doc", "the root must be a doc");
  }
  if (raw.content === undefined) return ok(emptyDoc());
  if (!Array.isArray(raw.content)) return invalid("doc.content", "content must be a list");

  const blocks = parseBlocks(raw.content, "doc.content", options);
  if (!blocks.ok) return blocks;
  return ok({ type: "doc", content: blocks.value });
}

/** Canonical JSON text for a document. */
export function serializeDoc(doc: DocNode): string {
  return JSON.stringify(doc);
}

/** Inverse of `serializeDoc`. */
export function deserializeDoc(json: string): Result<DocNode> {
  return parseDoc(json);
}

// ---------------------------------------------------------------------------
// Text and length
// ---------------------------------------------------------------------------

/** Visit every text-bearing block with a stable description of where it is. */
function walkTextBlocks(
  blocks: readonly BlockNode[],
  path: number[],
  context: string[],
  visit: (block: ParagraphNode | HeadingNode, path: number[], context: string) => void,
  offset = 0
): void {
  blocks.forEach((block, index) => {
    const here = [...path, index + offset];
    switch (block.type) {
      case "paragraph":
        visit(block, here, [...context, "paragraph"].join(">"));
        break;
      case "heading":
        visit(block, here, [...context, `heading${block.attrs.level}`].join(">"));
        break;
      case "bulletList":
      case "orderedList":
        block.content.forEach((item, itemIndex) => {
          const [first, ...rest] = item.content;
          const itemPath = [...here, itemIndex];
          const itemContext = [...context, block.type, "listItem"];
          visit(first, [...itemPath, 0], [...itemContext, "paragraph"].join(">"));
          walkTextBlocks(rest, itemPath, itemContext, visit, 1);
        });
        break;
      case "taskList":
        block.content.forEach((item, itemIndex) => {
          const [first, ...rest] = item.content;
          const itemPath = [...here, itemIndex];
          const itemContext = [
            ...context,
            "taskList",
            `taskItem(checked=${item.attrs.checked})`,
          ];
          visit(first, [...itemPath, 0], [...itemContext, "paragraph"].join(">"));
          walkTextBlocks(rest, itemPath, itemContext, visit, 1);
        });
        break;
    }
  });
}

/** Plain visible text, one line per text block. */
export function visibleText(doc: DocNode): string {
  const lines: string[] = [];
  walkTextBlocks(doc.content, [], [], (block) => {
    lines.push((block.content ?? []).map((t) => t.text).join(""));
  });
  return lines.join("\n");
}

/**
 * Number of visible characters (R3.7). This is the sum of text lengths, the
 * same measure the editor's character counter uses to enforce the limit.
 */
export function visibleLength(doc: DocNode): number {
  let total = 0;
  walkTextBlocks(doc.content, [], [], (block) => {
    for (const text of block.content ?? []) total += text.text.length;
  });
  return total;
}

export function isWithinContentLimit(doc: DocNode): boolean {
  return visibleLength(doc) <= MAX_CONTENT_CHARS;
}

export interface FormattedChar {
  char: string;
  /** Applied marks, e.g. "bold|link:https://example.com". Empty if plain. */
  marks: string;
  /** Block type chain, including heading level and checklist state. */
  context: string;
  /** Index path of the owning text block, so block boundaries are distinct. */
  path: string;
}

/**
 * Every visible character with its formatting and position. Two documents
 * are equivalent in the sense of R3.6 exactly when these lists are equal.
 */
export function formattedChars(doc: DocNode): FormattedChar[] {
  const chars: FormattedChar[] = [];
  walkTextBlocks(doc.content, [], [], (block, path, context) => {
    for (const text of block.content ?? []) {
      const marks = markSignature(text.marks);
      for (const char of text.text) {
        chars.push({ char, marks, context, path: path.join(".") });
      }
    }
  });
  return chars;
}

// ---------------------------------------------------------------------------
// Checklists (R15.3, R15.4)
// ---------------------------------------------------------------------------

export interface ChecklistEntry {
  /** Position among all checklist items, in document order. */
  index: number;
  label: string;
  completed: boolean;
}

function allTaskItems(blocks: readonly BlockNode[], out: TaskItemNode[] = []): TaskItemNode[] {
  for (const block of blocks) {
    if (block.type === "taskList") {
      for (const item of block.content) {
        out.push(item);
        allTaskItems(item.content.slice(1) as BlockNode[], out);
      }
    } else if (block.type === "bulletList" || block.type === "orderedList") {
      for (const item of block.content) allTaskItems(item.content.slice(1) as BlockNode[], out);
    }
  }
  return out;
}

/** Checklist items in document order. */
export function listChecklist(doc: DocNode): ChecklistEntry[] {
  return allTaskItems(doc.content).map((item, index) => ({
    index,
    label: (item.content[0].content ?? []).map((t) => t.text).join(""),
    completed: item.attrs.checked,
  }));
}

/**
 * Add an incomplete checklist item at the end of the page. Joins a trailing
 * checklist if the page ends with one. Returns a new document.
 */
export function appendChecklistItem(doc: DocNode, label: string): Result<DocNode> {
  const trimmed = label.trim();
  if (trimmed.length < CHECKLIST_LABEL_MIN || trimmed.length > CHECKLIST_LABEL_MAX) {
    return err(
      "validation",
      `Checklist item must be between ${CHECKLIST_LABEL_MIN} and ${CHECKLIST_LABEL_MAX} characters.`,
      "label"
    );
  }

  const item: TaskItemNode = {
    type: "taskItem",
    attrs: { checked: false },
    content: [{ type: "paragraph", content: [{ type: "text", text: trimmed }] }],
  };

  const blocks = [...doc.content];
  const last = blocks[blocks.length - 1];
  if (last && last.type === "taskList") {
    blocks[blocks.length - 1] = { type: "taskList", content: [...last.content, item] };
  } else {
    blocks.push({ type: "taskList", content: [item] });
  }
  return ok({ type: "doc", content: blocks });
}

/**
 * Set a checklist item's completion to exactly `completed`. Returns a new
 * document, or `not_found` when no item has that index.
 */
export function setChecklistItemCompleted(
  doc: DocNode,
  index: number,
  completed: boolean
): Result<DocNode> {
  // Work on a copy so the input is never mutated.
  const copy = structuredClone(doc);
  const item = allTaskItems(copy.content)[index];
  if (!Number.isInteger(index) || index < 0 || !item) {
    return err("not_found", "That checklist item could not be found.", "index");
  }
  item.attrs.checked = completed;
  return ok(copy);
}
