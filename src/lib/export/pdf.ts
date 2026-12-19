/**
 * PDF renderer for exports (R11.1, R11.3).
 *
 * The visible text and formatting of the exported item and its contents are
 * drawn with pdf-lib and the four standard Helvetica fonts (no font files, no
 * native modules). Layout is computed by the pure `layoutParts` step in
 * `pdf-layout.ts`; this file measures with the embedded fonts and draws.
 *
 * LIMITATION: the standard fonts only encode WinAnsi (Windows-1252). Non-Latin
 * scripts (CJK, Cyrillic, Arabic, ...) and emoji are replaced by "?" in PDF
 * export, one "?" per code point. Markdown export keeps full Unicode.
 *
 * Formatting: bold, italic and bold-italic use the matching Helvetica variant;
 * underline draws a line under the run; highlight draws a pale yellow
 * rectangle behind it; links are blue and underlined and carry a real link
 * annotation (URI action) over each laid-out piece of the link.
 */

import { PDFDocument, PDFFont, PDFPage, PDFString, StandardFonts, rgb } from "pdf-lib";
import type { PdfPart } from "./types";
import {
  type FontStyle,
  type LaidOutLine,
  type LaidOutMarker,
  type LaidOutRun,
  PAGE_HEIGHT,
  PAGE_MARGIN,
  PAGE_WIDTH,
  layoutParts,
  toPdfSafeText,
} from "./pdf-layout";

export { toPdfSafeText } from "./pdf-layout";
export {
  layoutParts,
  type FontStyle,
  type InlineFlags,
  type LaidOutLine,
  type LaidOutMarker,
  type LaidOutRun,
  type LayoutPage,
  type MarkerKind,
  type MeasureText,
  type PdfLayout,
} from "./pdf-layout";

export interface RenderPdfOptions {
  title?: string;
}

interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
  boldItalic: PDFFont;
}

const TEXT_COLOR = rgb(0, 0, 0);
const LINK_COLOR = rgb(0.05, 0.27, 0.8);
const HIGHLIGHT_COLOR = rgb(1, 0.95, 0.55);
const FOOTER_COLOR = rgb(0.4, 0.4, 0.4);
const FOOTER_SIZE = 9;

function pickFont(fonts: Fonts, style: FontStyle): PDFFont {
  if (style.bold) return style.italic ? fonts.boldItalic : fonts.bold;
  return style.italic ? fonts.italic : fonts.regular;
}

/** Only plain-ASCII http(s) destinations become link annotations. */
function isAnnotatableUrl(href: string): boolean {
  return /^https?:\/\/[\x21-\x7e]+$/i.test(href);
}

function addLinkAnnotation(
  doc: PDFDocument,
  page: PDFPage,
  href: string,
  x: number,
  y: number,
  width: number,
  height: number
): void {
  const annotation = doc.context.obj({
    Type: "Annot",
    Subtype: "Link",
    Rect: [x, y, x + width, y + height],
    Border: [0, 0, 0],
    A: { Type: "Action", S: "URI", URI: PDFString.of(href) },
  });
  page.node.addAnnot(doc.context.register(annotation));
}

function drawRun(
  doc: PDFDocument,
  page: PDFPage,
  fonts: Fonts,
  line: LaidOutLine,
  run: LaidOutRun
): void {
  const size = line.size;
  const baseline = PAGE_HEIGHT - line.baseline;
  const font = pickFont(fonts, { bold: line.heading || run.bold, italic: run.italic });
  const isLink = run.link !== null;

  if (run.highlight) {
    page.drawRectangle({
      x: run.x,
      y: baseline - size * 0.22,
      width: run.width,
      height: size * 1.1,
      color: HIGHLIGHT_COLOR,
    });
  }

  if (run.text.trim().length > 0) {
    page.drawText(run.text, {
      x: run.x,
      y: baseline,
      size,
      font,
      color: isLink ? LINK_COLOR : TEXT_COLOR,
    });
  }

  if (run.underline || isLink) {
    const y = baseline - size * 0.14;
    page.drawLine({
      start: { x: run.x, y },
      end: { x: run.x + run.width, y },
      thickness: Math.max(0.5, size * 0.06),
      color: isLink ? LINK_COLOR : TEXT_COLOR,
    });
  }

  if (run.link !== null && isAnnotatableUrl(run.link)) {
    addLinkAnnotation(doc, page, run.link, run.x, baseline - size * 0.25, run.width, size * 1.1);
  }
}

function drawMarker(page: PDFPage, fonts: Fonts, line: LaidOutLine, marker: LaidOutMarker): void {
  const size = line.size;
  const baseline = PAGE_HEIGHT - line.baseline;

  if (marker.kind === "task") {
    const side = size * 0.72;
    const x = marker.x + 1;
    page.drawRectangle({
      x,
      y: baseline,
      width: side,
      height: side,
      borderWidth: 0.8,
      borderColor: TEXT_COLOR,
    });
    if (marker.checked) {
      const thickness = Math.max(0.9, size * 0.1);
      page.drawLine({
        start: { x: x + side * 0.2, y: baseline + side * 0.5 },
        end: { x: x + side * 0.42, y: baseline + side * 0.22 },
        thickness,
        color: TEXT_COLOR,
      });
      page.drawLine({
        start: { x: x + side * 0.42, y: baseline + side * 0.22 },
        end: { x: x + side * 0.85, y: baseline + side * 0.82 },
        thickness,
        color: TEXT_COLOR,
      });
    }
    return;
  }

  if (marker.label.length > 0) {
    page.drawText(marker.label, {
      x: marker.x + (marker.kind === "bullet" ? 3 : 0),
      y: baseline,
      size,
      font: fonts.regular,
      color: TEXT_COLOR,
    });
  }
}

/**
 * Render export parts to PDF bytes. Never throws for content produced by the
 * page model; unknown nodes are skipped and unencodable characters become "?".
 */
export async function renderPdf(
  parts: PdfPart[],
  options?: { title?: string }
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const now = new Date();
  if (typeof options?.title === "string") doc.setTitle(toPdfSafeText(options.title));
  doc.setCreator("Jotti");
  doc.setProducer("Jotti (pdf-lib)");
  doc.setCreationDate(now);
  doc.setModificationDate(now);

  const fonts: Fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
    boldItalic: await doc.embedFont(StandardFonts.HelveticaBoldOblique),
  };

  // Cache widths of short strings (spaces, single characters of hard-split words).
  const cache = new Map<string, number>();
  const measure = (text: string, style: FontStyle, size: number): number => {
    const font = pickFont(fonts, style);
    if (text.length > 2) return font.widthOfTextAtSize(text, size);
    const key = `${style.bold ? "b" : ""}${style.italic ? "i" : ""}|${size}|${text}`;
    let width = cache.get(key);
    if (width === undefined) {
      width = font.widthOfTextAtSize(text, size);
      cache.set(key, width);
    }
    return width;
  };

  const layout = layoutParts(parts, measure);

  const pages = layout.pages.map(() => doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]));
  layout.pages.forEach((layoutPage, pageIndex) => {
    const page = pages[pageIndex];
    if (!page) return;
    for (const line of layoutPage.lines) {
      if (line.marker) drawMarker(page, fonts, line, line.marker);
      for (const run of line.runs) drawRun(doc, page, fonts, line, run);
    }
  });

  // Page numbers, once the total is known.
  const total = pages.length;
  pages.forEach((page, index) => {
    const label = `Page ${index + 1} of ${total}`;
    const width = fonts.regular.widthOfTextAtSize(label, FOOTER_SIZE);
    page.drawText(label, {
      x: (PAGE_WIDTH - width) / 2,
      y: PAGE_MARGIN / 2 - 3,
      size: FOOTER_SIZE,
      font: fonts.regular,
      color: FOOTER_COLOR,
    });
  });

  return doc.save();
}
