/**
 * Shared subject types and constants. Safe to import from client components.
 */

export const SUBJECT_NAME_MIN_LENGTH = 1;
export const SUBJECT_NAME_MAX_LENGTH = 100;
export const SUBJECT_DESCRIPTION_MAX_LENGTH = 500;

/** Suggested pastel colors the UI offers as swatches. All are valid #RRGGBB codes. */
export const SUBJECT_COLORS = [
  "#A5D8FF",
  "#B2F2BB",
  "#FFEC99",
  "#FFC9C9",
  "#D0BFFF",
  "#FFD8A8",
  "#99E9F2",
  "#FCC2D7",
] as const;

/** The color a new subject starts with in the form. */
export const DEFAULT_SUBJECT_COLOR: string = SUBJECT_COLORS[0];

export interface Subject {
  id: string;
  name: string;
  color: string;
  description: string;
  createdAt: string;
}

/** A subject together with the number of the student's pages filed under it. */
export type SubjectWithCount = Subject & { pageCount: number };

/** A page filed under a subject. */
export interface SubjectPage {
  id: string;
  title: string;
}

/** What subject Server Actions return to client components. */
export type SubjectActionResult<T = undefined> =
  | { ok: true; value?: T }
  | { ok: false; message: string; field?: string };
