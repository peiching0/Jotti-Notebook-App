import type {
  AiErrorBody,
  AiResult,
  AiTool,
  ApplyOrganizationOutcome,
  ApplyOrganizationRequest,
  SaveFlashcardsOutcome,
  SaveFlashcardsRequest,
} from "@/lib/ai/types";

export type ClientResult<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

export type AiSource = { kind: "page"; pageId: string } | { kind: "text"; text: string };

export const NETWORK_ERROR_MESSAGE = "Couldn't reach the server. Check your connection and try again.";
const GENERIC_ERROR_MESSAGE = "The AI service could not complete the request. Please try again.";
const NOT_CHANGED = "Your notes were not changed.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readErrorBody(body: unknown): { code: string; message: string } | null {
  if (!isRecord(body)) return null;
  const error: unknown = body.error;
  if (!isRecord(error)) return null;
  const { code, message } = error;
  if (typeof code !== "string" || typeof message !== "string") return null;
  const parsed: AiErrorBody["error"] = { code, message };
  return parsed;
}

function mapError(code: string, message: string): { code: string; message: string } {
  if (code === "not_authorized") {
    return { code, message: "That page is not accessible." };
  }
  if (code === "timeout" || code === "service_unavailable") {
    const text = message.trim().length > 0 ? message.trim() : GENERIC_ERROR_MESSAGE;
    return {
      code,
      message: /not changed/i.test(text) ? text : `${text} ${NOT_CHANGED}`,
    };
  }
  return { code, message: message.trim().length > 0 ? message : GENERIC_ERROR_MESSAGE };
}

async function postJson(
  url: string,
  payload: unknown,
  signal: AbortSignal,
): Promise<ClientResult<unknown>> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(payload),
      signal,
    });
  } catch (error) {
    if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) {
      return { ok: false, code: "aborted", message: "Request cancelled." };
    }
    return { ok: false, code: "network", message: NETWORK_ERROR_MESSAGE };
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch (error) {
    if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) {
      return { ok: false, code: "aborted", message: "Request cancelled." };
    }
    body = null;
  }

  if (!response.ok) {
    const parsed = readErrorBody(body);
    if (parsed) return { ok: false, ...mapError(parsed.code, parsed.message) };
    return { ok: false, code: "service_unavailable", message: `${GENERIC_ERROR_MESSAGE} ${NOT_CHANGED}` };
  }
  return { ok: true, value: body };
}

function unexpected(): { ok: false; code: string; message: string } {
  return { ok: false, code: "service_unavailable", message: `${GENERIC_ERROR_MESSAGE} ${NOT_CHANGED}` };
}

export async function runAiTool(
  tool: AiTool,
  source: AiSource,
  signal: AbortSignal,
): Promise<ClientResult<AiResult>> {
  const payload = source.kind === "page" ? { pageId: source.pageId } : { text: source.text };
  const response = await postJson(`/api/ai/${tool}`, payload, signal);
  if (!response.ok) return response;
  const body = response.value;
  if (isRecord(body) && isRecord(body.result) && body.result.tool === tool) {
    return { ok: true, value: body.result as unknown as AiResult };
  }
  return unexpected();
}

export async function applyOrganization(
  req: ApplyOrganizationRequest,
  signal: AbortSignal,
): Promise<ClientResult<ApplyOrganizationOutcome>> {
  const response = await postJson("/api/ai/apply-organization", req, signal);
  if (!response.ok) return response;
  const body = response.value;
  if (isRecord(body) && isRecord(body.outcome)) {
    return { ok: true, value: body.outcome as unknown as ApplyOrganizationOutcome };
  }
  return unexpected();
}

export async function saveFlashcards(
  req: SaveFlashcardsRequest,
  signal: AbortSignal,
): Promise<ClientResult<SaveFlashcardsOutcome>> {
  const response = await postJson("/api/ai/save-flashcards", req, signal);
  if (!response.ok) return response;
  const body = response.value;
  if (isRecord(body) && isRecord(body.outcome)) {
    return { ok: true, value: body.outcome as unknown as SaveFlashcardsOutcome };
  }
  return unexpected();
}
