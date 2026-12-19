/**
 * Pure PDF layout: turns export parts into positioned lines and pages without
 * touching pdf-lib. The caller supplies a `measure` function (text width for a
 * font style and size), which makes the layout deterministic and testable with
 * a fake font.
 *
 * Coordinates are "top-down": y grows from the top edge of the page. The
 * renderer converts to PDF coordinates (origin at the bottom-left).
 *
 * Text encoding limitation: PDF export uses the standard Helvetica fonts,
 * which only encode WinAnsi (Windows-1252). Every code point outside that set
 * (CJK, emoji, Cyrillic, ...) is replaced by "?" in the PDF. Markdown export
 * keeps full Unicode. `toPdfSafeText` implements the replacement with a
 * WinAnsi table (a table, not a try/catch on the font, so layout stays pure);
 * the tests check that every code point in the table is encodable by pdf-lib's
 * embedded Helvetica.
 *
 * Requirements: 11.1, 11.3.
 */

import type { PdfPart } from "./types";

// ---------------------------------------------------------------------------
// Page geometry and typography
// ---------------------------------------------------------------------------

/** A4 in points. */
export const PAGE_WIDTH = 595.28;
export const PAGE_HEIGHT = 841.89;
export const PAGE_MARGIN = 56;
export const CONTENT_WIDTH = PAGE_WIDTH - 2 * PAGE_MARGIN;
/** Lowest y (top-down) a line may reach. */
export const CONTENT_BOTTOM = PAGE_HEIGHT - PAGE_MARGIN;

export const BODY_SIZE = 11;
export const LINE_HEIGHT_FACTOR = 1.35;
/** Indentation added by each list nesting level. */
export const LIST_INDENT = 18;

/** Sizes of structure headings (notebook / section / page title). */
export const PART_HEADING_SIZES: Readonly<Record<1 | 2 | 3, number>> = { 1: 22, 2: 17, 3: 14 };
/** Sizes of headings inside a page (levels 1 to 6). */
export const DOC_HEADING_SIZES: readonly number[] = [20, 17, 15, 13, 12, 11];

const PARAGRAPH_AFTER = 6;
const LIST_ITEM_AFTER = 2;
const MAX_LIST_DEPTH = 40;
const MIN_TEXT_WIDTH = 60;
const EPS = 0.01;

// ---------------------------------------------------------------------------
// Text encoding
// ---------------------------------------------------------------------------

/** Windows-1252 code points above 0x7F that are not in Latin-1. */
const WIN_ANSI_EXTRA = new Set<number>([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152,
  0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a,
  0x0153, 0x017e, 0x0178,
]);

/** True when the standard fonts can draw this code point. */
export function isWinAnsiCodePoint(cp: number): boolean {
  return (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || WIN_ANSI_EXTRA.has(cp);
}

/**
 * Make text drawable with the standard fonts. Tabs become 4 spaces, line
 * breaks become one space, and each other code point that WinAnsi cannot
 * encode (including lone surrogates and control characters) becomes one "?".
 * Never throws.
 */
export function toPdfSafeText(text: string): string {
  const source = String(text).replace(/\r\n/g, "\n");
  let out = "";
  for (const ch of source) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0x09) out += "    ";
    else if (cp === 0x0a || cp === 0x0d) out += " ";
    else if (isWinAnsiCodePoint(cp)) out += ch;
    else out += "?";
  }
  return out;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface FontStyle {
  bold: boolean;
  italic: boolean;
}

/** Width in points of `text` drawn in the given style and size. */
export type MeasureText = (text: string, style: FontStyle, size: number) => number;

/** Source formatting of a run of text. */
export interface InlineFlags {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  highlight: boolean;
  /** Link destination, or null. */
  link: string | null;
}

export interface LaidOutRun extends InlineFlags {
  text: string;
  /** Left edge from the page's left edge. */
  x: number;
  width: number;
}

export type MarkerKind = "bullet" | "ordered" | "task";

/** List furniture drawn at the first line of a list item. Not document text. */
export interface LaidOutMarker {
  kind: MarkerKind;
  /** "•" for bullets, "1." for ordered items, "" for tasks. */
  label: string;
  checked: boolean;
  /** Left edge of the marker. */
  x: number;
}

export interface LaidOutLine {
  /** Distance from the page's top edge to the top of the line box. */
  top: number;
  height: number;
  /** Distance from the page's top edge to the text baseline. */
  baseline: number;
  size: number;
  /** Heading lines are drawn bold regardless of run flags. */
  heading: boolean;
  /** Left edge of the text column. */
  left: number;
  runs: LaidOutRun[];
  /** Right edge of the visible content, ignoring trailing spaces. */
  contentRight: number;
  marker: LaidOutMarker | null;
}

export interface LayoutPage {
  lines: LaidOutLine[];
}

export interface PdfLayout {
  /** Always at least one page. */
  pages: LayoutPage[];
}

// ---------------------------------------------------------------------------
// Reading the page model defensively
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface Segment {
  text: string;
  flags: InlineFlags;
}

const PLAIN: InlineFlags = {
  bold: false,
  italic: false,
  underline: false,
  highlight: false,
  link: null,
};

function readFlags(marks: unknown): InlineFlags {
  const flags: InlineFlags = { ...PLAIN };
  if (!Array.isArray(marks)) return flags;
  for (const mark of marks as unknown[]) {
    if (!isRecord(mark)) continue;
    switch (mark.type) {
      case "bold":
        flags.bold = true;
        break;
      case "italic":
        flags.italic = true;
        break;
      case "underline":
        flags.underline = true;
        break;
      case "highlight":
        flags.highlight = true;
        break;
      case "link": {
        const href = isRecord(mark.attrs) ? mark.attrs.href : undefined;
        if (typeof href === "string" && href.length > 0) flags.link = href;
        break;
      }
    }
  }
  return flags;
}

function readInline(content: unknown): Segment[] {
  const segments: Segment[] = [];
  if (!Array.isArray(content)) return segments;
  for (const node of content as unknown[]) {
    if (!isRecord(node) || node.type !== "text" || typeof node.text !== "string") continue;
    if (node.text.length === 0) continue;
    segments.push({ text: node.text, flags: readFlags(node.marks) });
  }
  return segments;
}

// ---------------------------------------------------------------------------
// Tokenizing and line breaking
// ---------------------------------------------------------------------------

interface Piece {
  text: string;
  flags: InlineFlags;
}

type Token =
  | { kind: "word"; pieces: Piece[] }
  | { kind: "space"; piece: Piece }
  | { kind: "break" };

/** Split segments into words, runs of spaces and forced line breaks. */
function tokenize(segments: readonly Segment[]): Token[] {
  const tokens: Token[] = [];
  let word: Piece[] | null = null;
  const flush = (): void => {
    if (word) tokens.push({ kind: "word", pieces: word });
    word = null;
  };

  for (const segment of segments) {
    const lines = segment.text.split(/\r\n|\r|\n/);
    lines.forEach((lineText, lineIndex) => {
      if (lineIndex > 0) {
        flush();
        tokens.push({ kind: "break" });
      }
      const safe = toPdfSafeText(lineText);
      if (safe.length === 0) return;
      safe.split(/( +)/).forEach((part, partIndex) => {
        if (part.length === 0) return;
        if (partIndex % 2 === 1) {
          flush();
          tokens.push({ kind: "space", piece: { text: part, flags: segment.flags } });
        } else {
          if (!word) word = [];
          word.push({ text: part, flags: segment.flags });
        }
      });
    });
  }
  flush();
  return tokens;
}

interface BuiltLine {
  /** Runs with x relative to the text column. */
  runs: LaidOutRun[];
  /** Relative right edge of visible content. */
  contentRight: number;
}

function sameFlags(a: InlineFlags, b: InlineFlags): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.highlight === b.highlight &&
    a.link === b.link
  );
}

/**
 * Greedy line breaking at word boundaries. Spaces are never dropped: a space
 * that does not fit hangs past the edge (it is not visible), further spaces
 * start the next line. A word wider than a line is split by code point.
 */
function breakLines(
  tokens: readonly Token[],
  avail: number,
  size: number,
  forceBold: boolean,
  measure: MeasureText
): BuiltLine[] {
  const lines: BuiltLine[] = [];
  let runs: LaidOutRun[] = [];
  let x = 0;
  let contentX = 0;
  let hasVisible = false;
  let hung = false;

  const width = (text: string, flags: InlineFlags): number => {
    const w = measure(text, { bold: forceBold || flags.bold, italic: flags.italic }, size);
    return Number.isFinite(w) && w > 0 ? w : 0;
  };

  const newLine = (): void => {
    lines.push({ runs, contentRight: contentX });
    runs = [];
    x = 0;
    contentX = 0;
    hasVisible = false;
    hung = false;
  };

  const put = (text: string, flags: InlineFlags, w: number, visible: boolean): void => {
    const last = runs[runs.length - 1];
    if (last && sameFlags(last, flags)) {
      last.text += text;
      last.width += w;
    } else {
      runs.push({ ...flags, text, x, width: w });
    }
    x += w;
    if (visible) {
      contentX = x;
      hasVisible = true;
    }
  };

  for (const token of tokens) {
    if (token.kind === "break") {
      newLine();
      continue;
    }

    if (token.kind === "space") {
      const { text, flags } = token.piece;
      const whole = width(text, flags);
      if (hasVisible && x + whole <= avail + EPS) {
        put(text, flags, whole, false);
        continue;
      }
      for (const ch of text) {
        const w = width(ch, flags);
        if (x + w <= avail + EPS) {
          put(ch, flags, w, false);
        } else if (hasVisible && !hung) {
          put(ch, flags, w, false);
          hung = true;
        } else {
          newLine();
          put(ch, flags, w, false);
        }
      }
      continue;
    }

    // Word.
    const widths = token.pieces.map((p) => width(p.text, p.flags));
    const total = widths.reduce((sum, w) => sum + w, 0);
    if (x + total <= avail + EPS) {
      token.pieces.forEach((p, i) => put(p.text, p.flags, widths[i] ?? 0, true));
      continue;
    }
    if (total <= avail + EPS) {
      newLine();
      token.pieces.forEach((p, i) => put(p.text, p.flags, widths[i] ?? 0, true));
      continue;
    }
    // Longer than a whole line: hard-split by code point.
    if (x > 0) newLine();
    for (const piece of token.pieces) {
      for (const ch of piece.text) {
        const w = width(ch, piece.flags);
        if (x > 0 && x + w > avail + EPS) newLine();
        put(ch, piece.flags, w, true);
      }
    }
  }

  if (runs.length > 0 || lines.length === 0) newLine();
  return lines;
}

// ---------------------------------------------------------------------------
// Blocks to units
// ---------------------------------------------------------------------------

/** A block of lines that is paginated together (paragraph, heading, list item text). */
interface Unit {
  lines: BuiltLine[];
  /** Absolute left edge of the text column. */
  left: number;
  size: number;
  lineHeight: number;
  heading: boolean;
  before: number;
  after: number;
  keepWithNext: boolean;
  marker: LaidOutMarker | null;
}

interface TextOptions {
  left: number;
  size: number;
  heading: boolean;
  before: number;
  after: number;
  marker: LaidOutMarker | null;
}

class UnitBuilder {
  readonly units: Unit[] = [];

  constructor(private readonly measure: MeasureText) {}

  addText(segments: readonly Segment[], options: TextOptions): void {
    const maxLeft = PAGE_WIDTH - PAGE_MARGIN - MIN_TEXT_WIDTH;
    const left = Math.min(options.left, maxLeft);
    const avail = PAGE_WIDTH - PAGE_MARGIN - left;
    const lines = breakLines(tokenize(segments), avail, options.size, options.heading, this.measure);
    this.units.push({
      lines,
      left,
      size: options.size,
      lineHeight: options.size * LINE_HEIGHT_FACTOR,
      heading: options.heading,
      before: options.before,
      after: options.after,
      keepWithNext: options.heading,
      marker: options.marker,
    });
  }

  addPartHeading(level: 1 | 2 | 3, text: string): void {
    if (text.trim().length === 0) return;
    const size = PART_HEADING_SIZES[level];
    this.addText([{ text, flags: PLAIN }], {
      left: PAGE_MARGIN,
      size,
      heading: true,
      before: size * 0.9,
      after: size * 0.35,
      marker: null,
    });
  }

  addBlock(
    block: unknown,
    left: number,
    depth: number,
    marker: LaidOutMarker | null,
    inItem: boolean
  ): void {
    if (!isRecord(block) || typeof block.type !== "string" || depth > MAX_LIST_DEPTH) return;

    switch (block.type) {
      case "paragraph":
        this.addText(readInline(block.content), {
          left,
          size: BODY_SIZE,
          heading: false,
          before: 0,
          after: inItem ? LIST_ITEM_AFTER : PARAGRAPH_AFTER,
          marker,
        });
        break;

      case "heading": {
        const raw = isRecord(block.attrs) ? block.attrs.level : undefined;
        const level =
          typeof raw === "number" && Number.isFinite(raw)
            ? Math.min(6, Math.max(1, Math.round(raw)))
            : 3;
        const size = DOC_HEADING_SIZES[level - 1] ?? BODY_SIZE;
        this.addText(readInline(block.content), {
          left,
          size,
          heading: true,
          before: size * 0.9,
          after: size * 0.35,
          marker,
        });
        break;
      }

      case "bulletList":
        this.addList(block, "bullet", left, depth);
        break;
      case "orderedList":
        this.addList(block, "ordered", left, depth);
        break;
      case "taskList":
        this.addList(block, "task", left, depth);
        break;

      default:
        break;
    }
  }

  private addList(
    list: Record<string, unknown>,
    kind: MarkerKind,
    left: number,
    depth: number
  ): void {
    if (!Array.isArray(list.content)) return;
    const itemType = kind === "task" ? "taskItem" : "listItem";
    const items = (list.content as unknown[]).filter(
      (item): item is Record<string, unknown> => isRecord(item) && item.type === itemType
    );
    if (items.length === 0) return;

    const labelFor = (index: number): string =>
      kind === "bullet" ? "\u2022" : kind === "ordered" ? `${index + 1}.` : "";
    let column = LIST_INDENT;
    if (kind === "ordered") {
      const widest = this.measure(labelFor(items.length - 1), { bold: false, italic: false }, BODY_SIZE);
      if (Number.isFinite(widest)) column = Math.max(LIST_INDENT, widest + 6);
    }

    const before = this.units.length;
    items.forEach((item, index) => {
      const textLeft = Math.min(left + column, PAGE_WIDTH - PAGE_MARGIN - MIN_TEXT_WIDTH);
      const attrs = isRecord(item.attrs) ? item.attrs : {};
      let marker: LaidOutMarker | null = {
        kind,
        label: labelFor(index),
        checked: kind === "task" && attrs.checked === true,
        x: left,
      };
      const children: unknown[] = Array.isArray(item.content) ? (item.content as unknown[]) : [];
      for (const child of children) {
        const carriesText =
          isRecord(child) && (child.type === "paragraph" || child.type === "heading");
        if (marker && !carriesText) {
          this.addEmptyMarkerLine(textLeft, marker);
          marker = null;
        }
        this.addBlock(child, textLeft, depth + 1, marker, true);
        if (carriesText) marker = null;
      }
      if (marker) this.addEmptyMarkerLine(textLeft, marker);
    });

    // Breathing room after a top-level list.
    const last = this.units[this.units.length - 1];
    if (depth === 0 && last && this.units.length > before) {
      last.after = Math.max(last.after, PARAGRAPH_AFTER);
    }
  }

  private addEmptyMarkerLine(left: number, marker: LaidOutMarker): void {
    this.addText([], {
      left,
      size: BODY_SIZE,
      heading: false,
      before: 0,
      after: LIST_ITEM_AFTER,
      marker,
    });
  }
}

// ---------------------------------------------------------------------------
// Pagination
// ---------------------------------------------------------------------------

function unitHeight(unit: Unit): number {
  return unit.lines.length * unit.lineHeight;
}

/**
 * Height needed to place `units[index]` together with what must stay with it:
 * following headings and the first two lines of the first non-heading unit.
 */
function neededHeight(units: readonly Unit[], index: number, gap: number): number {
  const first = units[index];
  if (!first) return gap;
  let total = gap + unitHeight(first);
  let current = first;
  let j = index;
  while (current.keepWithNext && j + 1 < units.length) {
    const next = units[j + 1];
    if (!next) break;
    const between = Math.max(current.after, next.before);
    if (next.keepWithNext) {
      total += between + unitHeight(next);
      current = next;
      j += 1;
    } else {
      total += between + Math.min(2, next.lines.length) * next.lineHeight;
      break;
    }
  }
  return total;
}

function paginate(units: readonly Unit[]): LayoutPage[] {
  const pages: LayoutPage[] = [{ lines: [] }];
  let page = pages[0] as LayoutPage;
  let y = PAGE_MARGIN;
  let previousAfter = 0;

  const startPage = (): void => {
    page = { lines: [] };
    pages.push(page);
    y = PAGE_MARGIN;
  };

  units.forEach((unit, index) => {
    let gap = page.lines.length === 0 ? 0 : Math.max(previousAfter, unit.before);

    // Keep a heading with the lines that follow it.
    if (unit.keepWithNext && page.lines.length > 0) {
      const need = neededHeight(units, index, gap);
      if (y + need > CONTENT_BOTTOM + EPS && need - gap <= CONTENT_BOTTOM - PAGE_MARGIN) {
        startPage();
        gap = 0;
      }
    }

    unit.lines.forEach((line, lineIndex) => {
      let top = y + (lineIndex === 0 ? gap : 0);
      if (page.lines.length > 0 && top + unit.lineHeight > CONTENT_BOTTOM + EPS) {
        startPage();
        top = y;
      }
      const baseline = top + (unit.lineHeight - unit.size) / 2 + unit.size * 0.8;
      const visible = line.runs.some((run) => run.text.trim().length > 0);
      page.lines.push({
        top,
        height: unit.lineHeight,
        baseline,
        size: unit.size,
        heading: unit.heading,
        left: unit.left,
        runs: line.runs.map((run) => ({ ...run, x: run.x + unit.left })),
        contentRight: visible ? unit.left + line.contentRight : unit.left,
        marker: lineIndex === 0 ? unit.marker : null,
      });
      y = top + unit.lineHeight;
    });
    previousAfter = unit.after;
  });

  return pages;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Lay out export parts onto A4 pages. Unknown parts and unknown nodes are
 * skipped; the function does not throw for any input the page model can
 * produce.
 */
export function layoutParts(parts: readonly PdfPart[], measure: MeasureText): PdfLayout {
  const builder = new UnitBuilder(measure);

  for (const part of Array.isArray(parts) ? (parts as readonly unknown[]) : []) {
    if (!isRecord(part)) continue;
    if (part.kind === "heading") {
      const raw = typeof part.level === "number" ? Math.round(part.level) : 1;
      const level: 1 | 2 | 3 = raw >= 3 ? 3 : raw === 2 ? 2 : 1;
      builder.addPartHeading(level, typeof part.text === "string" ? part.text : "");
    } else if (part.kind === "doc" && isRecord(part.doc) && Array.isArray(part.doc.content)) {
      for (const block of part.doc.content as unknown[]) {
        builder.addBlock(block, PAGE_MARGIN, 0, null, false);
      }
    }
  }

  return { pages: paginate(builder.units) };
}
