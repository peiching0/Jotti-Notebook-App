/**
 * Reminder dispatch worker core (R13.6, R13.8). Pure orchestration over ports,
 * so it is testable with fakes. The Supabase wiring is in dispatch-supabase.ts
 * and the HTTP trigger is src/app/api/reminders/dispatch/route.ts.
 *
 * Per due reminder:
 *   1. claim it atomically; a reminder that was cancelled (deleted) or taken
 *      by another run fails the claim and is skipped (R13.6)
 *   2. load the owner and target; if either is gone the reminder fails
 *   3. try the in-app and the email channel independently; either failing
 *      never blocks the other
 *   4. at least one channel delivered -> delivered (R13.8); both failed ->
 *      released for the next run while the reminder is younger than
 *      DELIVERY_RETRY_MS, otherwise failed
 *
 * runOnce never throws: one bad reminder does not stop the batch.
 */

import { buildReminderMessage, type EmailSender } from "./email";
import { DELIVERY_WINDOW_MS, type ReminderTargetType } from "./types";

/** A reminder that keeps failing on both channels is retried for this long, then marked failed. */
export const DELIVERY_RETRY_MS = 5 * 60_000;
/** Most reminders examined per run. */
export const DISPATCH_BATCH_LIMIT = 200;
/** Reminders processed at the same time within one run. */
export const DISPATCH_CONCURRENCY = 5;

export interface DueReminder {
  id: string;
  ownerId: string;
  targetType: ReminderTargetType;
  targetId: string;
  remindAt: Date;
}

export interface ReminderContext {
  ownerId: string;
  ownerEmail: string;
  ownerName: string;
  targetTitle: string;
  targetType: ReminderTargetType;
  /** Due date or start time of the target, when it has one. */
  targetDue: Date | null;
}

export interface NewNotification {
  ownerId: string;
  reminderId: string;
  title: string;
  body: string;
}

/** The persistence port. The real implementation uses the service role. */
export interface DispatchStore {
  /** Active reminders with remind_at <= now, ordered by remind_at, at most `limit`. */
  findDue(now: Date, limit: number): Promise<DueReminder[]>;
  /** Resolves true only for the one caller that got the reminder. False if it is gone or taken. */
  claim(reminderId: string, now: Date): Promise<boolean>;
  /** Null when the target or the owner no longer exists. */
  loadContext(reminder: DueReminder): Promise<ReminderContext | null>;
  /** In-app channel. A second notification for the same reminder resolves as success. */
  createNotification(notification: NewNotification): Promise<void>;
  /** status = delivered, delivered_at = now. */
  markDelivered(reminderId: string, now: Date): Promise<void>;
  /** Gives the claim back so the next run retries. */
  release(reminderId: string): Promise<void>;
  markFailed(reminderId: string): Promise<void>;
}

export interface DispatchPorts {
  store: DispatchStore;
  email: EmailSender;
  now: () => Date;
}

export interface DispatchSummary {
  examined: number;
  delivered: number;
  failed: number;
  retried: number;
  skipped: number;
}

export interface Dispatcher {
  runOnce(): Promise<DispatchSummary>;
}

// --- pure helpers ----------------------------------------------------------

export function isDueNow(remindAt: Date, now: Date): boolean {
  return remindAt.getTime() <= now.getTime();
}

/** R13.8: delivered when at least one channel delivered. */
export function deliveryOutcome(channels: {
  inApp: boolean;
  email: boolean;
}): "delivered" | "none" {
  return channels.inApp || channels.email ? "delivered" : "none";
}

/** R13.8: delivered within one minute after the reminder time. */
export function isWithinDeliveryWindow(remindAt: Date, deliveredAt: Date): boolean {
  const delta = deliveredAt.getTime() - remindAt.getTime();
  return delta >= 0 && delta <= DELIVERY_WINDOW_MS;
}

// --- dispatcher ------------------------------------------------------------

type Outcome = "delivered" | "failed" | "retried" | "skipped";

/** Runs a channel and reports whether it succeeded. Never throws. */
async function attempt(channel: () => Promise<void>): Promise<boolean> {
  try {
    await channel();
    return true;
  } catch {
    return false;
  }
}

export function createDispatcher(ports: DispatchPorts): Dispatcher {
  const { store, email, now } = ports;

  /** Both channels failed (or something unexpected happened): retry while young, else fail. */
  async function retryOrFail(reminder: DueReminder): Promise<Outcome> {
    if (now().getTime() - reminder.remindAt.getTime() < DELIVERY_RETRY_MS) {
      await store.release(reminder.id);
      return "retried";
    }
    await store.markFailed(reminder.id);
    return "failed";
  }

  async function processOne(reminder: DueReminder): Promise<Outcome> {
    let claimed: boolean;
    try {
      claimed = await store.claim(reminder.id, now());
    } catch {
      return "skipped";
    }
    if (!claimed) return "skipped";

    try {
      const context = await store.loadContext(reminder);
      if (!context) {
        await store.markFailed(reminder.id);
        return "failed";
      }

      const message = buildReminderMessage({
        targetType: context.targetType,
        targetTitle: context.targetTitle,
        remindAt: reminder.remindAt,
        ownerName: context.ownerName,
      });

      const [inApp, emailed] = await Promise.all([
        attempt(() =>
          store.createNotification({
            ownerId: context.ownerId,
            reminderId: reminder.id,
            title: message.title,
            body: message.body,
          })
        ),
        attempt(() =>
          email.send({ to: context.ownerEmail, subject: message.subject, text: message.text })
        ),
      ]);

      if (deliveryOutcome({ inApp, email: emailed }) === "delivered") {
        await store.markDelivered(reminder.id, now());
        return "delivered";
      }
      return await retryOrFail(reminder);
    } catch {
      // An unexpected store failure after the claim. Give the claim back (or fail
      // the reminder once it is old) so it is not stuck.
      try {
        return await retryOrFail(reminder);
      } catch {
        return "skipped";
      }
    }
  }

  return {
    async runOnce() {
      const summary: DispatchSummary = {
        examined: 0,
        delivered: 0,
        failed: 0,
        retried: 0,
        skipped: 0,
      };

      let due: DueReminder[];
      try {
        due = await store.findDue(now(), DISPATCH_BATCH_LIMIT);
      } catch {
        console.error("Reminder dispatch could not load the due reminders.");
        return summary;
      }
      summary.examined = due.length;

      let next = 0;
      const worker = async (): Promise<void> => {
        while (next < due.length) {
          const reminder = due[next++];
          const outcome = await processOne(reminder);
          summary[outcome] += 1;
        }
      };
      const workers = Array.from({ length: Math.min(DISPATCH_CONCURRENCY, due.length) }, worker);
      await Promise.all(workers);

      return summary;
    },
  };
}
