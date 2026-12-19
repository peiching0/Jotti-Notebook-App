/**
 * Shared template types. Safe to import from client components.
 */

/** The ten fixed templates, in display order (R16.1). */
export const TEMPLATE_NAMES = [
  "Lecture Notes",
  "Chapter Summaries",
  "Reading Notes",
  "Research Notes",
  "Assignment Notes",
  "Group Project Notes",
  "Meeting Notes",
  "Revision Notes",
  "Exam Preparation Notes",
  "AI Reading Analysis",
] as const;

export type TemplateName = (typeof TEMPLATE_NAMES)[number];

/** What the picker needs. The structure document stays in the store. */
export interface Template {
  id: string;
  name: string;
  sortOrder: number;
}

/** The page a template created. */
export interface CreatedPage {
  id: string;
  title: string;
  sectionId: string;
}

/** What the template Server Action returns to client components. */
export type TemplateActionResult =
  | { ok: true; value: { id: string; title: string } }
  | { ok: false; message: string; field?: string };
