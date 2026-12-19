/**
 * Notification_Service: the student's in-app notifications.
 *
 * Requirements: 13.6, 13.8 (in-app channel).
 *
 *   - notifications are created only by the dispatch worker (service role)
 *   - a student lists, marks read, and deletes their own notifications
 *   - a notification that is missing, owned by someone else, or addressed
 *     with a malformed id reports the same `not_authorized` error
 *
 * Ownership is enforced by Row Level Security, so this module is free of I/O.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { isUuid, type StoreError } from "@/lib/services/organization/service";
import type { Notification } from "@/lib/reminders/types";

export type { StoreError, Notification };

export const DEFAULT_LIST_LIMIT = 100;
export const MAX_LIST_LIMIT = 200;

export interface ListOptions {
  limit?: number;
}

/**
 * The persistence port. Every method runs as the signed-in student, so rows
 * owned by anyone else are invisible: a lookup finds nothing and an update or
 * delete affects zero rows.
 */
export interface NotificationStore {
  /** Newest first (created_at desc, then id desc), at most `limit` rows. */
  list(limit: number): Promise<{ data: Notification[] | null; error: StoreError | null }>;
  /** Number of unread notifications the student owns. */
  countUnread(): Promise<{ count: number | null; error: StoreError | null }>;
  /** Sets read_at. `updated` is false when no visible notification matched. */
  markRead(id: string, readAt: string): Promise<{ updated: boolean; error: StoreError | null }>;
  /** Sets read_at on every unread notification the student owns. */
  markAllRead(readAt: string): Promise<{ error: StoreError | null }>;
  /** `deleted` is false when no visible notification matched. */
  remove(id: string): Promise<{ deleted: boolean; error: StoreError | null }>;
}

export interface NotificationService {
  list(options?: ListOptions): Promise<Result<Notification[]>>;
  unreadCount(): Promise<Result<number>>;
  markRead(id: string): Promise<Result<null>>;
  markAllRead(): Promise<Result<null>>;
  remove(id: string): Promise<Result<null>>;
}

const notAccessible = <T>() =>
  err<T>("not_authorized", "That notification is not accessible.");

const unavailable = <T>() =>
  err<T>("service_unavailable", "We couldn't complete that request. Please try again.");

/** A requested limit becomes an integer between 1 and MAX_LIST_LIMIT. */
export function clampLimit(limit: number | undefined): number {
  if (limit === undefined || typeof limit !== "number" || !Number.isFinite(limit)) {
    return DEFAULT_LIST_LIMIT;
  }
  return Math.min(MAX_LIST_LIMIT, Math.max(1, Math.floor(limit)));
}

/** Short label for the unread badge and screen readers. */
export function describeUnread(count: number): string {
  const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  if (n === 0) return "No unread notifications";
  if (n === 1) return "1 unread notification";
  return `${n} unread notifications`;
}

export function createNotificationService(
  store: NotificationStore,
  now: () => Date = () => new Date()
): NotificationService {
  return {
    async list(options) {
      const { data, error } = await store.list(clampLimit(options?.limit));
      if (error || !data) return unavailable();
      return ok(data);
    },

    async unreadCount() {
      const { count, error } = await store.countUnread();
      if (error || count === null) return unavailable();
      return ok(count);
    },

    async markRead(id) {
      if (typeof id !== "string" || !isUuid(id)) return notAccessible();
      const { updated, error } = await store.markRead(id, now().toISOString());
      if (error) return unavailable();
      if (!updated) return notAccessible();
      return ok(null);
    },

    async markAllRead() {
      const { error } = await store.markAllRead(now().toISOString());
      if (error) return unavailable();
      return ok(null);
    },

    async remove(id) {
      if (typeof id !== "string" || !isUuid(id)) return notAccessible();
      const { deleted, error } = await store.remove(id);
      if (error) return unavailable();
      if (!deleted) return notAccessible();
      return ok(null);
    },
  };
}
