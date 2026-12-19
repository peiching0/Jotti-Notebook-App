/**
 * Reminder dispatch endpoint (R13.6, R13.8). A scheduler calls it every minute;
 * each call delivers the reminders that are due (in-app and email).
 *
 * Authentication: `Authorization: Bearer <CRON_SECRET>`. Not a user session, so
 * this path must be public in src/lib/auth/routes.ts (the middleware would
 * otherwise answer 401).
 *
 * Scheduling (R13.8 needs delivery within 1 minute, so run every minute):
 *
 *   - Supabase pg_cron + pg_net:
 *       select cron.schedule('jotti-dispatch-reminders', '* * * * *', $$
 *         select net.http_post(
 *           url := 'https://YOUR-APP-HOST/api/reminders/dispatch',
 *           headers := jsonb_build_object('Authorization', 'Bearer YOUR_CRON_SECRET')
 *         );
 *       $$);
 *     (net.http_get works too; this route accepts GET and POST.)
 *   - Vercel Cron: add { "path": "/api/reminders/dispatch", "schedule": "* * * * *" }
 *     to vercel.json "crons" and set CRON_SECRET in the project environment;
 *     Vercel sends it as the Bearer token. (Per-minute cron needs a plan that allows it.)
 *   - Any external scheduler: GET/POST with the same header once a minute.
 *
 * One run examines at most 200 reminders and takes about 10 seconds at most.
 * Runs are safe to overlap: each reminder is claimed atomically.
 */

import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createDispatcherFromEnv } from "@/lib/reminders/dispatch-supabase";

export const dynamic = "force-dynamic";

const PREFIX = "Bearer ";

/** Constant-time comparison of the presented token with the secret. */
function isAuthorized(header: string | null, secret: string): boolean {
  if (!header || !header.startsWith(PREFIX)) return false;
  const presented = Buffer.from(header.slice(PREFIX.length), "utf8");
  const expected = Buffer.from(secret, "utf8");
  if (presented.length !== expected.length) return false;
  return timingSafeEqual(presented, expected);
}

async function handle(request: Request): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "Dispatch is not configured" }, { status: 503 });
  }
  if (!isAuthorized(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const summary = await createDispatcherFromEnv().runOnce();
    return NextResponse.json(summary);
  } catch {
    return NextResponse.json({ error: "Dispatch failed" }, { status: 500 });
  }
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
