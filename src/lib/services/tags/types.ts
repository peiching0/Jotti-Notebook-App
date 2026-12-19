/**
 * Shared tag types. Safe to import from client components.
 */

export const TARGET_TYPES = ["page", "task", "event"] as const;
export type TargetType = (typeof TARGET_TYPES)[number];

export function isTargetType(value: unknown): value is TargetType {
  return typeof value === "string" && (TARGET_TYPES as readonly string[]).includes(value);
}

export interface Tag {
  id: string;
  name: string;
  createdAt: string;
}

/** One piece of content carrying a tag. */
export interface TaggedItem {
  type: TargetType;
  id: string;
  title: string;
}

/** What tag Server Actions return to client components. */
export type TagActionResult<T = undefined> =
  | { ok: true; value: T }
  | { ok: false; message: string; field?: string };
