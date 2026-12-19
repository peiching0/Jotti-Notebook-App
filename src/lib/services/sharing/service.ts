/**
 * Sharing_Service: share notebooks and pages with other students.
 *
 * Requirements: 10.1-10.9.
 *
 *   - only the owner shares an item, and that is checked before the
 *     recipient's email is looked up, so a non-owner learns nothing about
 *     which emails have accounts (R10.4)
 *   - an unregistered email, or the caller's own account, is rejected and no
 *     share is created (R10.2, R10.3)
 *   - sharing the same item with the same student again changes the level
 *     instead of creating a second share (R10.1)
 *   - a share that is missing, belongs to someone else, or is addressed with a
 *     malformed id reports the same `not_authorized` error (R10.6-R10.9)
 *
 * Row Level Security is the authorization backbone (it covers view and edit
 * access to contained items); this module adds the checks that produce clear
 * messages and keeps the store port free of I/O decisions.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { validateEmail, normalizeEmail } from "@/lib/services/account/validation";
import { isUuid, NOT_AUTHENTICATED, type StoreError } from "@/lib/services/organization/service";
import {
  type AccessLevel,
  type EffectiveAccess,
  type Recipient,
  type ShareGrant,
  type ShareItemType,
  type SharedNotebook,
  type SharedWithMe,
  isAccessLevel,
  isShareItemType,
} from "./types";

export type { StoreError };

/**
 * The persistence port. Every method runs as the signed-in student under Row
 * Level Security.
 */
export interface SharingStore {
  /** The signed-in student's id. `NOT_AUTHENTICATED` arrives as `error.code`. */
  currentUserId(): Promise<{ userId: string | null; error: StoreError | null }>;
  /** Whether the caller owns the notebook or page. */
  ownsItem(
    itemType: ShareItemType,
    itemId: string
  ): Promise<{ owns: boolean; error: StoreError | null }>;
  /** The profile id for an email (already normalized), or null if none. */
  findProfileIdByEmail(
    email: string
  ): Promise<{ profileId: string | null; error: StoreError | null }>;
  /** Unique violations (23505) and denials (42501) arrive as `error.code`. */
  insertShare(input: {
    itemType: ShareItemType;
    itemId: string;
    recipientId: string;
    level: AccessLevel;
  }): Promise<{ shareId: string | null; error: StoreError | null }>;
  /** Changes the level of the share for (item, recipient); null when none matched. */
  updateShareLevelForRecipient(input: {
    itemType: ShareItemType;
    itemId: string;
    recipientId: string;
    level: AccessLevel;
  }): Promise<{ shareId: string | null; error: StoreError | null }>;
  /** `updated` is false when no share the caller owns matched. */
  updateShareLevel(
    shareId: string,
    level: AccessLevel
  ): Promise<{ updated: boolean; error: StoreError | null }>;
  /** `deleted` is false when no share the caller owns matched. */
  deleteShare(shareId: string): Promise<{ deleted: boolean; error: StoreError | null }>;
  /** Recipients of an item the caller owns, in any order. */
  listRecipients(
    itemType: ShareItemType,
    itemId: string
  ): Promise<{ data: Recipient[] | null; error: StoreError | null }>;
  /** Shares naming the caller as recipient, with readable titles, any order. */
  listSharedWithMe(): Promise<{ data: SharedWithMe[] | null; error: StoreError | null }>;
  /**
   * A notebook the caller owns or received, with its sections and pages already
   * ordered by creation time then id. `notebook` is null when it cannot be read.
   */
  loadSharedNotebook(
    notebookId: string
  ): Promise<{ notebook: SharedNotebook | null; error: StoreError | null }>;
}

// PostgreSQL error codes the mapping relies on.
const UNIQUE_VIOLATION = "23505";
const INSUFFICIENT_PRIVILEGE = "42501";

const unavailable = <T>() =>
  err<T>("service_unavailable", "We couldn't complete that request. Please try again.");

const notOwner = <T>() => err<T>("not_authorized", "Only the owner can share this item.");

const cannotChangeShare = <T>() => err<T>("not_authorized", "You can't change this share.");

const notAccessibleNotebook = <T>() =>
  err<T>("not_authorized", "That notebook is not accessible.");

const signInRequired = <T>() => err<T>("not_authorized", "You need to sign in to continue.");

/** Whether the level lets a student change content (R10.7, R10.8). */
export function canModify(level: EffectiveAccess): boolean {
  return level === "owner" || level === "edit";
}

/** Only the owner re-shares or revokes (R10.7, R10.8). */
export function canShare(level: EffectiveAccess): boolean {
  return level === "owner";
}

/** Only the owner deletes the top-level shared item (R10.8). */
export function canDeleteTopLevel(level: EffectiveAccess): boolean {
  return level === "owner";
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Title (case-insensitive), then id. Pure; returns a new array. */
export function sortSharedWithMe(items: readonly SharedWithMe[]): SharedWithMe[] {
  return [...items].sort(
    (a, b) =>
      compareText(a.title.toLowerCase(), b.title.toLowerCase()) ||
      compareText(a.itemId, b.itemId) ||
      compareText(a.shareId, b.shareId)
  );
}

export function createSharingService(store: SharingStore) {
  /** Maps a failed store call to the result to return. */
  function storeFailure<T>(error: StoreError): Result<T> {
    return error.code === NOT_AUTHENTICATED ? signInRequired() : unavailable();
  }

  return {
    /** R10.1-R10.4. Re-sharing with the same student changes the level. */
    async share(input: {
      itemType: ShareItemType;
      itemId: string;
      recipientEmail: string;
      level: AccessLevel;
    }): Promise<Result<ShareGrant>> {
      const { itemType, itemId, recipientEmail, level } = input;

      if (!isShareItemType(itemType)) {
        return err("validation", "Choose a notebook or a page to share.", "itemType");
      }
      if (!isAccessLevel(level)) {
        return err("validation", "Choose View only or Can edit.", "level");
      }
      if (typeof itemId !== "string" || !isUuid(itemId)) return notOwner();

      // Ownership first: a non-owner never reaches the email lookup (R10.4).
      const ownership = await store.ownsItem(itemType, itemId);
      if (ownership.error) return storeFailure(ownership.error);
      if (!ownership.owns) return notOwner();

      if (typeof recipientEmail !== "string") {
        return err("validation", "Enter a valid email address.", "recipientEmail");
      }
      const validated = validateEmail(recipientEmail);
      if (!validated.ok) {
        return err("validation", validated.error.message, "recipientEmail");
      }
      const email = normalizeEmail(validated.value);

      const lookup = await store.findProfileIdByEmail(email);
      if (lookup.error) return storeFailure(lookup.error);
      if (!lookup.profileId) {
        return err("validation", "No account exists for that email address.", "recipientEmail");
      }

      const me = await store.currentUserId();
      if (me.error || !me.userId) return me.error ? storeFailure(me.error) : signInRequired();
      if (lookup.profileId === me.userId) {
        return err("validation", "You can't share an item with yourself.", "recipientEmail");
      }

      const recipientId = lookup.profileId;
      const inserted = await store.insertShare({ itemType, itemId, recipientId, level });

      if (inserted.error) {
        if (inserted.error.code === UNIQUE_VIOLATION) {
          const updated = await store.updateShareLevelForRecipient({
            itemType,
            itemId,
            recipientId,
            level,
          });
          if (updated.error) return storeFailure(updated.error);
          if (!updated.shareId) return notOwner();
          return ok({ shareId: updated.shareId, recipientId, email, level });
        }
        if (inserted.error.code === INSUFFICIENT_PRIVILEGE) return notOwner();
        return storeFailure(inserted.error);
      }
      if (!inserted.shareId) return unavailable();
      return ok({ shareId: inserted.shareId, recipientId, email, level });
    },

    /** R10.5. Owner only; an item with no shares gives an empty list. */
    async listRecipients(
      itemType: ShareItemType,
      itemId: string
    ): Promise<Result<Recipient[]>> {
      if (!isShareItemType(itemType) || typeof itemId !== "string" || !isUuid(itemId)) {
        return err("not_authorized", "Only the owner can see who has access.");
      }

      const ownership = await store.ownsItem(itemType, itemId);
      if (ownership.error) return storeFailure(ownership.error);
      if (!ownership.owns) {
        return err("not_authorized", "Only the owner can see who has access.");
      }

      const { data, error } = await store.listRecipients(itemType, itemId);
      if (error || !data) return unavailable();
      return ok(data);
    },

    /** R10.6. A missing, foreign or malformed share all report the same error. */
    async revoke(shareId: string): Promise<Result<null>> {
      if (typeof shareId !== "string" || !isUuid(shareId)) return cannotChangeShare();

      const { deleted, error } = await store.deleteShare(shareId);
      if (error) return storeFailure(error);
      if (!deleted) return cannotChangeShare();
      return ok(null);
    },

    /** Changes a recipient's access level. Owner only, same error as revoke. */
    async updateLevel(shareId: string, level: AccessLevel): Promise<Result<null>> {
      if (!isAccessLevel(level)) {
        return err("validation", "Choose View only or Can edit.", "level");
      }
      if (typeof shareId !== "string" || !isUuid(shareId)) return cannotChangeShare();

      const { updated, error } = await store.updateShareLevel(shareId, level);
      if (error) return storeFailure(error);
      if (!updated) return cannotChangeShare();
      return ok(null);
    },

    /** The items other students shared with the caller. */
    async listSharedWithMe(): Promise<Result<SharedWithMe[]>> {
      const { data, error } = await store.listSharedWithMe();
      if (error) return storeFailure(error);
      if (!data) return unavailable();
      return ok(sortSharedWithMe(data));
    },

    /** R10.7, R10.9. Inaccessible, missing and malformed ids look the same. */
    async sharedNotebook(notebookId: string): Promise<Result<SharedNotebook>> {
      if (typeof notebookId !== "string" || !isUuid(notebookId)) return notAccessibleNotebook();

      const { notebook, error } = await store.loadSharedNotebook(notebookId);
      if (error) return storeFailure(error);
      if (!notebook) return notAccessibleNotebook();
      return ok(notebook);
    },
  };
}

export type SharingService = ReturnType<typeof createSharingService>;
