/**
 * Shared contracts for export and import. Pure types: safe to import from
 * anywhere (server, client, tests).
 */

import type { DocNode } from "@/lib/core/doc";

/** What can be exported: one page, one section (its pages) or a whole notebook. */
export type ExportItemType = "notebook" | "section" | "page";

export const EXPORT_ITEM_TYPES: readonly ExportItemType[] = ["notebook", "section", "page"];

export function isExportItemType(value: unknown): value is ExportItemType {
  return typeof value === "string" && (EXPORT_ITEM_TYPES as readonly string[]).includes(value);
}

export type ExportFormat = "md" | "pdf";

export function isExportFormat(value: unknown): value is ExportFormat {
  return value === "md" || value === "pdf";
}

/** One piece of a PDF: a structural heading, or a page's content. */
export type PdfPart =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "doc"; doc: DocNode };

/** An uploaded file offered for import. `type` is what the browser reported. */
export interface ImportFileInput {
  name: string;
  type: string;
  bytes: Uint8Array;
}

/** One page to create from an imported file. */
export interface ImportedPage {
  /** Already trimmed, 1 to 100 characters. */
  title: string;
  doc: DocNode;
}

/** Maximum size of an imported file (R11.5, R11.7). */
export const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
