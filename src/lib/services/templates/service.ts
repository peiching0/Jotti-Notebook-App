/**
 * Template_Service: the ten fixed page templates and page creation from one.
 *
 * Requirements: 16.1-16.5.
 *
 *   - the template list is the fixed set, ordered by sort order (R16.1)
 *   - a new page holds the template's predefined structure, stored in its
 *     canonical form (R16.2, R16.3)
 *   - an unknown template creates no page (R16.4)
 *   - a section that is missing, owned by someone else, or addressed with a
 *     malformed id creates no page and reports `not_authorized` (R16.5)
 *
 * Authorization is enforced by Row Level Security and the owner trigger on
 * `pages`; this module is free of I/O.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { parseDoc } from "@/lib/core/doc";
import { isUuid, type StoreError } from "@/lib/services/organization/service";
import { type CreatedPage, type Template, TEMPLATE_NAMES } from "./types";

export type { StoreError, Template };
export { TEMPLATE_NAMES };

/** `pages_title_length`: titles are 1-100 characters. */
export const PAGE_TITLE_MAX_LENGTH = 100;
/** Total title attempts: the plain name, then "(2)" through "(20)". */
export const MAX_TITLE_ATTEMPTS = 20;

/** A template with its structure, as the store reads it. */
export interface StoredTemplate {
  id: string;
  name: string;
  /** Raw jsonb as read from the database; validated before use. */
  structureDoc: unknown;
}

/**
 * The persistence port. Every method runs as the signed-in student.
 */
export interface TemplateStore {
  /** Every template, any order, without structure documents. */
  listTemplates(): Promise<{ data: Template[] | null; error: StoreError | null }>;
  /** `template` is null when no template has that id. */
  getTemplate(
    templateId: string
  ): Promise<{ template: StoredTemplate | null; error: StoreError | null }>;
  /**
   * 23505 means the section already has a page with that title. 42501 / 23503
   * mean the section is not editable by the student or does not exist.
   */
  insertPage(input: {
    sectionId: string;
    title: string;
    contentDoc: unknown;
  }): Promise<{ page: { id: string } | null; error: StoreError | null }>;
}

// PostgreSQL error codes the mapping relies on.
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";
const INSUFFICIENT_PRIVILEGE = "42501";

const templateNotFound = <T>() => err<T>("not_found", "That template was not found.", "template");

const sectionNotAccessible = <T>() =>
  err<T>("not_authorized", "That section is not accessible.", "section");

const unavailable = <T>() =>
  err<T>("service_unavailable", "We couldn't complete that request. Please try again.");

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Sort order, then name, then id. Pure; returns a new array. */
export function sortTemplates(templates: readonly Template[]): Template[] {
  return [...templates].sort(
    (a, b) => a.sortOrder - b.sortOrder || compareText(a.name, b.name) || compareText(a.id, b.id)
  );
}

/**
 * The title for the nth attempt (1-based): the name, then "<name> (2)" and
 * so on. The name is shortened when needed so the title stays within the
 * database limit.
 */
export function titleForAttempt(name: string, attempt: number): string {
  if (attempt <= 1) return name.slice(0, PAGE_TITLE_MAX_LENGTH);
  const suffix = ` (${attempt})`;
  return `${name.slice(0, PAGE_TITLE_MAX_LENGTH - suffix.length).trimEnd()}${suffix}`;
}

export function createTemplateService(store: TemplateStore) {
  return {
    /** R16.1. */
    async listTemplates(): Promise<Result<Template[]>> {
      const { data, error } = await store.listTemplates();
      if (error || !data) return unavailable();
      return ok(sortTemplates(data));
    },

    /** R16.2-R16.5. A rejected request creates no page. */
    async createFromTemplate(templateId: string, sectionId: string): Promise<Result<CreatedPage>> {
      if (typeof templateId !== "string" || !isUuid(templateId)) return templateNotFound();
      if (typeof sectionId !== "string" || !isUuid(sectionId)) return sectionNotAccessible();

      const found = await store.getTemplate(templateId);
      if (found.error) return unavailable();
      if (!found.template) return templateNotFound();

      const doc = parseDoc(found.template.structureDoc);
      if (!doc.ok) return unavailable();

      for (let attempt = 1; attempt <= MAX_TITLE_ATTEMPTS; attempt += 1) {
        const title = titleForAttempt(found.template.name, attempt);
        const { page, error } = await store.insertPage({
          sectionId,
          title,
          contentDoc: doc.value,
        });

        if (error) {
          if (error.code === UNIQUE_VIOLATION) continue;
          if (error.code === FOREIGN_KEY_VIOLATION || error.code === INSUFFICIENT_PRIVILEGE) {
            return sectionNotAccessible();
          }
          return unavailable();
        }
        if (!page) return unavailable();
        return ok({ id: page.id, title, sectionId });
      }

      return err("validation", "Could not name the new page.");
    },
  };
}

export type TemplateService = ReturnType<typeof createTemplateService>;
