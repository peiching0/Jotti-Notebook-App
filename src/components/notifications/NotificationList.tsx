"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  deleteNotificationAction,
  markAllNotificationsReadAction,
  markNotificationReadAction,
} from "@/app/notifications/actions";
import { LocalTime } from "@/components/reminders/LocalTime";
import type { Notification, ReminderActionResult } from "@/lib/reminders/types";

const GENERIC_ERROR = "Something went wrong. Please try again.";

function sortNewestFirst(items: readonly Notification[]): Notification[] {
  return [...items].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)
  );
}

export function NotificationList({
  initialNotifications,
}: {
  initialNotifications: Notification[];
}) {
  const router = useRouter();
  const [items, setItems] = useState<Notification[]>(() =>
    sortNewestFirst(initialNotifications)
  );
  const [pending, setPending] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  // Re-sync when the server sends fresh data (e.g. after router.refresh()).
  useEffect(() => {
    setItems(sortNewestFirst(initialNotifications));
  }, [initialNotifications]);

  const unreadCount = items.filter((n) => n.readAt === null).length;

  async function run(
    action: () => Promise<ReminderActionResult>,
    onSuccess: () => void,
    message: string
  ) {
    setPending(true);
    setBanner(null);
    try {
      const result = await action();
      if (!result.ok) {
        setBanner(result.message);
        return;
      }
      onSuccess();
      setAnnouncement(message);
      router.refresh();
    } catch {
      setBanner(GENERIC_ERROR);
    } finally {
      setPending(false);
    }
  }

  function markRead(notification: Notification) {
    void run(
      () => markNotificationReadAction(notification.id),
      () => {
        const readAt = new Date().toISOString();
        setItems((prev) => prev.map((n) => (n.id === notification.id ? { ...n, readAt } : n)));
      },
      "Notification marked as read."
    );
  }

  function markAllRead() {
    void run(
      () => markAllNotificationsReadAction(),
      () => {
        const readAt = new Date().toISOString();
        setItems((prev) => prev.map((n) => (n.readAt === null ? { ...n, readAt } : n)));
      },
      "All notifications marked as read."
    );
  }

  function remove(notification: Notification) {
    void run(
      () => deleteNotificationAction(notification.id),
      () => setItems((prev) => prev.filter((n) => n.id !== notification.id)),
      "Notification deleted."
    );
  }

  return (
    <div className="space-y-4">
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {items.length === 0 ? (
        <div className="rounded-xl bg-sky-softer p-4 text-center text-sm text-ink-muted">
          <p className="font-semibold text-ink">No notifications yet</p>
          <p className="mt-1">Reminders that reach you will show up here.</p>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-ink-muted">
              {unreadCount === 0
                ? "All caught up"
                : `${unreadCount} unread ${unreadCount === 1 ? "notification" : "notifications"}`}
            </p>
            <button
              type="button"
              onClick={markAllRead}
              disabled={pending || unreadCount === 0}
              className="btn-ghost px-3 py-1 text-sm"
            >
              Mark all as read
            </button>
          </div>

          {banner ? (
            <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
              {banner}
            </p>
          ) : null}

          <ul aria-label="Your notifications" className="space-y-3">
            {items.map((notification) => {
              const unread = notification.readAt === null;
              return (
                <li
                  key={notification.id}
                  className={`card ${unread ? "border-l-4 border-sky-400" : ""}`}
                >
                  <div className="space-y-2">
                    <div className="flex items-start gap-2">
                      {unread ? (
                        <span
                          aria-hidden="true"
                          className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-sky-500"
                        />
                      ) : null}
                      <div className="min-w-0">
                        <h2
                          className={`break-words text-base text-ink ${
                            unread ? "font-bold" : "font-normal"
                          }`}
                        >
                          {unread ? <span className="sr-only">Unread: </span> : null}
                          {notification.title}
                        </h2>
                        <p
                          className={`mt-1 break-words text-sm ${
                            unread ? "text-ink" : "text-ink-muted"
                          }`}
                        >
                          {notification.body}
                        </p>
                        <LocalTime
                          iso={notification.createdAt}
                          className="mt-1 block text-xs text-ink-muted"
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {unread ? (
                        <button
                          type="button"
                          onClick={() => markRead(notification)}
                          disabled={pending}
                          aria-label={`Mark “${notification.title}” as read`}
                          className="btn-ghost px-3 py-1 text-sm"
                        >
                          Mark as read
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => remove(notification)}
                        disabled={pending}
                        aria-label={`Delete “${notification.title}”`}
                        className="btn-ghost px-3 py-1 text-sm text-rose-700"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
