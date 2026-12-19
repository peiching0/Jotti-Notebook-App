/**
 * Shared sharing types. Safe to import from client components.
 *
 * Requirements: 10.1-10.9.
 */

export const SHARE_ITEM_TYPES = ["notebook", "page"] as const;
export type ShareItemType = (typeof SHARE_ITEM_TYPES)[number];

export const ACCESS_LEVELS = ["view", "edit"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

/** What a student can hold on an item: a share level, ownership, or nothing. */
export type EffectiveAccess = AccessLevel | "owner" | "none";

export function isShareItemType(value: unknown): value is ShareItemType {
  return typeof value === "string" && (SHARE_ITEM_TYPES as readonly string[]).includes(value);
}

export function isAccessLevel(value: unknown): value is AccessLevel {
  return typeof value === "string" && (ACCESS_LEVELS as readonly string[]).includes(value);
}

/** One recipient of an item the caller owns (R10.5). */
export interface Recipient {
  shareId: string;
  recipientId: string;
  email: string;
  displayName: string;
  level: AccessLevel;
}

/** What a successful share returns. */
export interface ShareGrant {
  shareId: string;
  recipientId: string;
  email: string;
  level: AccessLevel;
}

/** An item another student shared with the caller. */
export interface SharedWithMe {
  shareId: string;
  itemType: ShareItemType;
  itemId: string;
  title: string;
  level: AccessLevel;
}

/** A notebook the caller can open, owned or shared. */
export interface SharedNotebook {
  id: string;
  name: string;
  level: AccessLevel | "owner";
  sections: { id: string; name: string; pages: { id: string; title: string }[] }[];
}

/** What sharing Server Actions return to client components. */
export type SharingActionResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; field?: string };
