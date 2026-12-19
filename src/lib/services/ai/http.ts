/**
 * Small shared helpers for the /api/ai route handlers.
 */

import { NextResponse } from "next/server";
import type { AppError, ErrorCode } from "@/lib/core/result";
import type { AiErrorBody } from "@/lib/ai/types";

const STATUS: Record<ErrorCode, number> = {
  validation: 400,
  not_authorized: 403,
  not_found: 404,
  conflict: 409,
  locked: 423,
  timeout: 504,
  // The AI upstream failed.
  service_unavailable: 502,
};

export function statusFor(error: AppError): number {
  return STATUS[error.code];
}

export function errorBody(error: AppError): AiErrorBody {
  return { error: { code: error.code, message: error.message } };
}

/** An error response. Only the code and the message are sent. */
export function jsonError(error: AppError): NextResponse {
  return NextResponse.json(errorBody(error), { status: statusFor(error) });
}

const BODY_MUST_BE_JSON: AppError = {
  code: "validation",
  message: "The request body must be JSON.",
};

/**
 * Reads a JSON body. A declared length over `maxBytes` is refused with 413
 * before anything is read; a body that does not parse is a validation error.
 */
export async function readJsonBody(
  request: Request,
  maxBytes = 1_000_000
): Promise<{ ok: true; body: unknown } | { ok: false; response: NextResponse }> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return {
      ok: false,
      response: NextResponse.json(
        errorBody({ code: "validation", message: "The request is too large.", field: "body" }),
        { status: 413 }
      ),
    };
  }
  try {
    const text = await request.text();
    // The header can be missing or wrong: measure what was actually sent.
    if (text.length > maxBytes) {
      return {
        ok: false,
        response: NextResponse.json(
          errorBody({ code: "validation", message: "The request is too large.", field: "body" }),
          { status: 413 }
        ),
      };
    }
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: jsonError(BODY_MUST_BE_JSON) };
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
