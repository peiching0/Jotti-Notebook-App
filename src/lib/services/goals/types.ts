/**
 * Shared goal types. Pure types: safe to import from server code, client
 * components and tests.
 */

export const GOAL_TITLE_MAX = 200;
export const GOAL_DESCRIPTION_MAX = 1000;

export interface Goal {
  id: string;
  title: string;
  description: string;
  /** Integer 0 to 100. A completed goal always has progress 100 (R20.5). */
  progress: number;
  completed: boolean;
  createdAt: string;
}

/** What goal Server Actions return to client components. */
export type GoalActionResult<T = undefined> =
  | { ok: true; value: T }
  | { ok: false; message: string; field?: string };
