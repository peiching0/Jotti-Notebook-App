/**
 * Email channel for reminder delivery (R13.8) and the pure message builder
 * shared by the in-app and email channels.
 *
 * Server-only: `createResendEmailSender` carries an API key. Never log the
 * key or include it in an error message.
 */

import type { ReminderTargetType } from "./types";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

/** Sends one email. Rejects on any failure. */
export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

export const EMAIL_TIMEOUT_MS = 10_000;
export const RESEND_ENDPOINT = "https://api.resend.com/emails";

export const NOTIFICATION_TITLE_MAX = 200;
export const NOTIFICATION_BODY_MAX = 1000;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g;

/** Control characters become spaces; runs of whitespace collapse; ends are trimmed. */
function clean(value: string): string {
  return value.replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim();
}

function cap(value: string, max: number): string {
  return Array.from(value).slice(0, max).join("");
}

const TYPE_LABEL: Record<ReminderTargetType, string> = {
  task: "task",
  event: "event",
  goal: "goal",
};

export interface ReminderMessageInput {
  targetType: ReminderTargetType;
  targetTitle: string;
  remindAt: Date;
  ownerName: string;
}

export interface ReminderMessage {
  /** In-app notification title (1-200 characters). */
  title: string;
  /** In-app notification body (at most 1000 characters). */
  body: string;
  subject: string;
  text: string;
}

function formatUtc(date: Date): string {
  if (Number.isNaN(date.getTime())) return "soon";
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** Plain text only. Control characters are stripped and the title is capped at 200 characters. */
export function buildReminderMessage(input: ReminderMessageInput): ReminderMessage {
  const label = TYPE_LABEL[input.targetType] ?? "item";
  const targetTitle = clean(input.targetTitle) || "Untitled";
  const ownerName = clean(input.ownerName);
  const when = formatUtc(input.remindAt);

  const title = cap(`Reminder: ${targetTitle}`, NOTIFICATION_TITLE_MAX).trim();
  const body = cap(`Your ${label} "${targetTitle}" has a reminder (${when}).`, NOTIFICATION_BODY_MAX);
  const subject = title;
  const greeting = ownerName ? `Hi ${ownerName},` : "Hi,";
  const text = `${greeting}\n\n${body}\n\nJotti`;

  return { title, body, subject, text };
}

export interface ResendOptions {
  apiKey: string;
  from: string;
  fetchImpl?: typeof fetch;
  /** Overrides EMAIL_TIMEOUT_MS (tests). */
  timeoutMs?: number;
}

export function createResendEmailSender(options: ResendOptions): EmailSender {
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? EMAIL_TIMEOUT_MS;

  return {
    async send(message) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        let response: Response;
        try {
          response = await fetchImpl(RESEND_ENDPOINT, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${options.apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              from: options.from,
              to: [message.to],
              subject: message.subject,
              text: message.text,
            }),
            signal: controller.signal,
          });
        } catch {
          // The underlying error text is not forwarded: it could echo request details.
          throw new Error(
            controller.signal.aborted ? "Email request timed out" : "Email request failed"
          );
        }
        if (!response.ok) {
          throw new Error(`Email provider rejected the request (status ${response.status})`);
        }
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Used when no email provider is configured; in-app delivery still works. */
export function createNoopEmailSender(): EmailSender {
  return {
    async send() {
      throw new Error("Email is not configured");
    },
  };
}
