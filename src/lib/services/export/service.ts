/**
 * Export_Service: PDF / Markdown export and Markdown / plain-text import.
 *
 * Requirements: 11.1-11.9.
 *
 *   - only the owner can export; a malformed id, a missing item and an item
 *     owned by someone else all give the same `not_authorized` answer, and
 *     nothing but the ownership check reads the item first (R11.4)
 *   - the target section of an import must be one the student owns; that is
 *     checked before the file is even parsed (R11.9)
 *   - a rejected file (type, size, malformed) creates no page (R11.6-R11.8)
 *   - an import is all-or-nothing: if a page cannot be created, the pages
 *     this call already created are deleted again (R11.5)
 *
 * The renderers and the file parser are injected, so this module is free of
 * I/O and of the pdf library.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { type DocNode, emptyDoc, parseDoc } from "@/lib/core/doc";
import { isUuid, NOT_AUTHENTICATED, type StoreError } from "@/lib/services/organization/service";
import { sanitizeFilename } from "@/lib/services/attachments/rules";
import {
  type ExportFormat,
  type ExportItemType,
  type ImportFileInput,
  type ImportedPage,
  type PdfPart,
  isExportFormat,
  isExportItemType,
} from "@/lib/export/types";

export type { StoreError };

/** `pages_title_length`: titles are 1-100 characters. */
export const PAGE_TITLE_MAX_LENGTH = 100;
/** Total title attempts per imported page: the plain title, then "(2)" onward. */
export const MAX_TITLE_ATTEMPTS = 20;

/** Longest base name (before the extension) of an exported file. */
const FILENAME_BASE_MAX = 200;

export const MARKDOWN_CONTENT_TYPE = "text/markdown; charset=utf-8";
export const PDF_CONTENT_TYPE = "application/pdf";

/** A page as the store reads it. `content` is the raw jsonb, validated before use. */
export interface ExportPageData {
  title: string;
  content: unknown;
}

export interface ExportSectionData {
  title: string;
  pages: ExportPageData[];
}

/**
 * Everything an export covers, in export order (sections and pages by
 * creation time, then id). A page export has exactly one page.
 */
export type ExportTree =
  | { kind: "notebook"; title: string; sections: ExportSectionData[] }
  | { kind: "section"; title: string; pages: ExportPageData[] }
  | { kind: "page"; title: string; pages: ExportPageData[] };

/** The persistence port. Every method runs as the signed-in student. */
export interface ExportStore {
  /** True only when the signed-in student is the item's owner. */
  ownsItem(
    itemType: ExportItemType,
    itemId: string
  ): Promise<{ owns: boolean; error: StoreError | null }>;
  /** Reads the item and its contents; `tree` is null when it cannot be read. */
  loadExportTree(
    itemType: ExportItemType,
    itemId: string
  ): Promise<{ tree: ExportTree | null; error: StoreError | null }>;
  /** True only when the section exists and the student owns it. */
  sectionEditable(
    sectionId: string
  ): Promise<{ editable: boolean; error: StoreError | null }>;
  /**
   * 23505 means the section already has a page with that title. 42501 / 23503
   * mean the section is not editable by the student or does not exist.
   */
  insertPage(input: {
    sectionId: string;
    title: string;
    contentDoc: unknown;
  }): Promise<{ id: string | null; error: StoreError | null }>;
  /** Deletes pages by id (rollback of a failed import). */
  deletePages(ids: string[]): Promise<{ error: StoreError | null }>;
}

/** The pure modules the service relies on. */
export interface ExportDeps {
  docToMarkdown(doc: DocNode): string;
  pageToMarkdown(title: string, doc: DocNode, headingLevel: number): string;
  renderPdf(parts: PdfPart[], options?: { title?: string }): Promise<Uint8Array>;
  parseImport(file: ImportFileInput): Result<ImportedPage[]>;
}

export interface ExportedFile {
  filename: string;
  contentType: string;
  bytes: Uint8Array;
}

export interface ImportedPageRef {
  id: string;
  title: string;
}

// PostgreSQL error codes the mapping relies on.
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const INSUFFICIENT_PRIVILEGE = "42501";

const NOT_OWNER_MESSAGE = "You are not the owner of this item.";
const SECTION_NOT_ACCESSIBLE_MESSAGE = "That section is not accessible.";

const notOwner = <T>() => err<T>("not_authorized", NOT_OWNER_MESSAGE);

const sectionNotAccessible = <T>() =>
  err<T>("not_authorized", SECTION_NOT_ACCESSIBLE_MESSAGE, "section");

const exportUnavailable = <T>() =>
  err<T>("service_unavailable", "The export could not be created. Please try again.");

const importUnavailable = <T>() =>
  err<T>("service_unavailable", "The import could not be completed. Please try again.");

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * File name for an exported item: the sanitized title without an extension-like
 * tail, plus ".md" or ".pdf". An unusable title gives "export".
 */
export function exportFilename(title: string, format: ExportFormat): string {
  const trimmed = title.trim();
  let base = sanitizeFilename(trimmed);
  // sanitizeFilename answers "file" when nothing usable is left.
  if (base === "file" && trimmed.toLowerCase() !== "file") base = "";
  base = base.replace(/\.[A-Za-z][A-Za-z0-9]{0,7}$/, "");
  base = base.slice(0, FILENAME_BASE_MAX);
  const last = base.charCodeAt(base.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) base = base.slice(0, -1);
  base = base.replace(/[\s.]+$/, "").replace(/^\.+/, "");
  if (base.length === 0) base = "export";
  return `${base}.${format}`;
}

/**
 * A page title that is not in `taken`: the base itself, else "<base> (2)",
 * "<base> (3)" and so on. The base is shortened when needed so the title
 * stays within the 100 character limit.
 */
export function uniqueTitle(base: string, taken: ReadonlySet<string>): string {
  const first = base.slice(0, PAGE_TITLE_MAX_LENGTH);
  if (!taken.has(first)) return first;
  for (let n = 2; ; n += 1) {
    const suffix = ` (${n})`;
    const candidate = `${base.slice(0, PAGE_TITLE_MAX_LENGTH - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** A stored document, or an empty one when the stored content is unusable. */
function docOrEmpty(content: unknown): DocNode {
  const parsed = parseDoc(content, { dropInvalidLinks: true });
  return parsed.ok ? parsed.value : emptyDoc();
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function joinMarkdown(parts: string[]): string {
  const cleaned = parts.map((part) => part.replace(/\n+$/, "")).filter((part) => part.length > 0);
  return `${cleaned.join("\n\n")}\n`;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export function createExportService(store: ExportStore, deps: ExportDeps) {
  function buildMarkdown(tree: ExportTree): string {
    const parts: string[] = [];
    if (tree.kind === "notebook") {
      parts.push(`# ${oneLine(tree.title)}`);
      for (const section of tree.sections) {
        parts.push(`## ${oneLine(section.title)}`);
        for (const page of section.pages) {
          parts.push(deps.pageToMarkdown(page.title, docOrEmpty(page.content), 3));
        }
      }
    } else if (tree.kind === "section") {
      parts.push(`# ${oneLine(tree.title)}`);
      for (const page of tree.pages) {
        parts.push(deps.pageToMarkdown(page.title, docOrEmpty(page.content), 2));
      }
    } else {
      for (const page of tree.pages) {
        parts.push(deps.pageToMarkdown(page.title, docOrEmpty(page.content), 1));
      }
    }
    return joinMarkdown(parts);
  }

  function buildPdfParts(tree: ExportTree): PdfPart[] {
    const parts: PdfPart[] = [];
    const addPage = (page: ExportPageData, level: 1 | 2 | 3) => {
      parts.push({ kind: "heading", level, text: oneLine(page.title) });
      parts.push({ kind: "doc", doc: docOrEmpty(page.content) });
    };
    if (tree.kind === "notebook") {
      parts.push({ kind: "heading", level: 1, text: oneLine(tree.title) });
      for (const section of tree.sections) {
        parts.push({ kind: "heading", level: 2, text: oneLine(section.title) });
        for (const page of section.pages) addPage(page, 3);
      }
    } else if (tree.kind === "section") {
      parts.push({ kind: "heading", level: 1, text: oneLine(tree.title) });
      for (const page of tree.pages) addPage(page, 2);
    } else {
      for (const page of tree.pages) addPage(page, 1);
    }
    return parts;
  }

  return {
    /** R11.1-R11.4. A rejected request produces no document. */
    async exportItem(
      itemType: ExportItemType,
      itemId: string,
      format: ExportFormat
    ): Promise<Result<ExportedFile>> {
      if (!isExportItemType(itemType)) {
        return err("validation", "Choose a notebook, section or page to export.", "itemType");
      }
      if (!isExportFormat(format)) {
        return err("validation", "Choose Markdown or PDF.", "format");
      }
      if (typeof itemId !== "string" || !isUuid(itemId)) return notOwner();

      const owner = await store.ownsItem(itemType, itemId);
      if (owner.error) {
        return owner.error.code === NOT_AUTHENTICATED
          ? err("not_authorized", "You need to sign in to export.")
          : exportUnavailable();
      }
      if (!owner.owns) return notOwner();

      const loaded = await store.loadExportTree(itemType, itemId);
      if (loaded.error) return exportUnavailable();
      if (!loaded.tree) return notOwner();
      const tree = loaded.tree;

      try {
        const filename = exportFilename(tree.title, format);
        if (format === "md") {
          const text = buildMarkdown(tree);
          return ok({
            filename,
            contentType: MARKDOWN_CONTENT_TYPE,
            bytes: new TextEncoder().encode(text),
          });
        }
        const bytes = await deps.renderPdf(buildPdfParts(tree), { title: tree.title });
        return ok({ filename, contentType: PDF_CONTENT_TYPE, bytes });
      } catch {
        return exportUnavailable();
      }
    },

    /** R11.5-R11.9. A rejected or failed import leaves no page behind. */
    async importFile(
      sectionId: string,
      file: ImportFileInput
    ): Promise<Result<{ pages: ImportedPageRef[] }>> {
      if (typeof sectionId !== "string" || !isUuid(sectionId)) return sectionNotAccessible();

      const target = await store.sectionEditable(sectionId);
      if (target.error) {
        return target.error.code === NOT_AUTHENTICATED
          ? err("not_authorized", "You need to sign in to import.")
          : importUnavailable();
      }
      if (!target.editable) return sectionNotAccessible();

      let parsed: Result<ImportedPage[]>;
      try {
        parsed = deps.parseImport(file);
      } catch {
        return importUnavailable();
      }
      if (!parsed.ok) return parsed;
      if (parsed.value.length === 0) {
        return err("validation", "The file is malformed: it has no content to import.", "file");
      }

      const created: ImportedPageRef[] = [];
      const taken = new Set<string>();

      const rollback = async () => {
        if (created.length === 0) return;
        // Best effort: the original failure is what the student is told.
        await store.deletePages(created.map((page) => page.id)).catch(() => undefined);
      };

      for (const page of parsed.value) {
        const blocked = new Set(taken);
        let done = false;

        for (let attempt = 1; attempt <= MAX_TITLE_ATTEMPTS && !done; attempt += 1) {
          const title = uniqueTitle(page.title, blocked);
          let inserted: { id: string | null; error: StoreError | null };
          try {
            inserted = await store.insertPage({
              sectionId,
              title,
              contentDoc: page.doc,
            });
          } catch {
            await rollback();
            return importUnavailable();
          }

          if (inserted.error) {
            if (inserted.error.code === UNIQUE_VIOLATION) {
              blocked.add(title);
              continue;
            }
            await rollback();
            if (
              inserted.error.code === FOREIGN_KEY_VIOLATION ||
              inserted.error.code === INSUFFICIENT_PRIVILEGE ||
              inserted.error.code === NOT_AUTHENTICATED
            ) {
              return sectionNotAccessible();
            }
            return importUnavailable();
          }
          if (!inserted.id) {
            await rollback();
            return importUnavailable();
          }

          created.push({ id: inserted.id, title });
          taken.add(title);
          done = true;
        }

        if (!done) {
          await rollback();
          return err("validation", "Could not name an imported page.", "file");
        }
      }

      return ok({ pages: created });
    },
  };
}

export type ExportService = ReturnType<typeof createExportService>;
