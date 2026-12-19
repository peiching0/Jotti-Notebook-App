/**
 * HTTP helpers for the attachment route handlers (pure, testable).
 */

import type { AppError, ErrorCode } from "@/lib/core/result";
import type { AttachmentErrorBody } from "./types";

const STATUS: Record<ErrorCode, number> = {
  validation: 400,
  not_found: 404,
  not_authorized: 403,
  conflict: 409,
  locked: 423,
  timeout: 504,
  service_unavailable: 503,
};

/** Status for a service error. A file over the size limit is "413 Payload Too Large". */
export function statusFor(error: AppError): number {
  if (error.code === "validation" && error.field === "size") return 413;
  return STATUS[error.code];
}

export function validationError(message: string, field: string): AppError {
  return { code: "validation", message, field };
}

export function errorBody(error: AppError): AttachmentErrorBody {
  return { error: { code: error.code, message: error.message } };
}

/**
 * Content-Disposition with the original file name preserved (R4.5): an ASCII
 * fallback plus the RFC 5987 UTF-8 form for names with other characters.
 */
export function contentDisposition(kind: "attachment" | "inline", filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
