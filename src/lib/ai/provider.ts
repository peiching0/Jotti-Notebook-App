/**
 * AI provider adapter for any OpenAI-compatible `/chat/completions` API.
 *
 * Server-only: it carries an API key. Never log the key, the request body or
 * the provider's response text, and never put them in an error message.
 */

import { AI_TIMEOUT_MS, AiProviderError, type AiCompletionRequest, type AiProvider } from "./types";

export const AI_TIMEOUT_MESSAGE = "The AI did not respond in time.";
export const AI_UNAVAILABLE_MESSAGE = "The AI service could not complete the request.";
export const AI_CANCELLED_MESSAGE = "The AI request was cancelled.";
export const AI_NOT_CONFIGURED_MESSAGE = "The AI service is not configured.";

export const DEFAULT_AI_MODEL = "gpt-4o-mini";
const TEMPERATURE = 0.3;

export interface OpenAiCompatibleOptions {
  apiKey: string;
  /** Includes the version prefix, e.g. https://api.openai.com/v1. Trailing slashes are tolerated. */
  baseUrl: string;
  model: string;
  fetchImpl?: typeof fetch;
  /** Defaults to AI_TIMEOUT_MS (30 s). Covers headers and reading the body. */
  timeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Pulls `choices[0].message.content` out of a parsed body, or null. */
function extractContent(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const choices = body.choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const first: unknown = choices[0];
  if (!isRecord(first)) return null;
  const message = first.message;
  if (!isRecord(message)) return null;
  const content = message.content;
  if (typeof content !== "string") return null;
  const trimmed = content.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function createOpenAiCompatibleProvider(options: OpenAiCompatibleOptions): AiProvider {
  const fetchImpl: typeof fetch = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? AI_TIMEOUT_MS;
  const endpoint = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;

  return {
    async complete(request: AiCompletionRequest): Promise<string> {
      const { signal } = request;
      if (signal?.aborted) {
        throw new AiProviderError("unavailable", AI_CANCELLED_MESSAGE);
      }

      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const onCallerAbort = (): void => controller.abort();
      signal?.addEventListener("abort", onCallerAbort, { once: true });

      // Rejects when either the timer or the caller aborts, so a fetch or body
      // read that ignores the abort signal still stops waiting.
      const aborted = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(new Error("aborted")), {
          once: true,
        });
      });
      aborted.catch(() => undefined);

      try {
        const payload: Record<string, unknown> = {
          model: options.model,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.user },
          ],
          temperature: TEMPERATURE,
        };
        if (request.maxTokens !== undefined) payload.max_tokens = request.maxTokens;

        const response = await Promise.race([
          fetchImpl(endpoint, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${options.apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
          }),
          aborted,
        ]);
        if (!response.ok) {
          throw new AiProviderError("unavailable", AI_UNAVAILABLE_MESSAGE);
        }

        const text = await Promise.race([response.text(), aborted]);
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new AiProviderError("unavailable", AI_UNAVAILABLE_MESSAGE);
        }
        const content = extractContent(parsed);
        if (content === null) {
          throw new AiProviderError("unavailable", AI_UNAVAILABLE_MESSAGE);
        }
        return content;
      } catch (error) {
        if (timedOut) throw new AiProviderError("timeout", AI_TIMEOUT_MESSAGE);
        if (signal?.aborted) throw new AiProviderError("unavailable", AI_CANCELLED_MESSAGE);
        if (error instanceof AiProviderError) throw error;
        // The underlying error text is not forwarded: it could echo request details.
        throw new AiProviderError("unavailable", AI_UNAVAILABLE_MESSAGE);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onCallerAbort);
      }
    },
  };
}

function notConfiguredProvider(): AiProvider {
  return {
    async complete() {
      throw new AiProviderError("unavailable", AI_NOT_CONFIGURED_MESSAGE);
    },
  };
}

/**
 * Reads AI_API_KEY, AI_API_BASE_URL (include the version prefix, e.g.
 * https://api.openai.com/v1) and AI_MODEL (default "gpt-4o-mini"). When the
 * key or base URL is missing, every call fails with "not configured" so the
 * app degrades gracefully.
 */
export function createAiProviderFromEnv(
  env: Record<string, string | undefined> = process.env
): AiProvider {
  const apiKey = env.AI_API_KEY?.trim();
  const baseUrl = env.AI_API_BASE_URL?.trim();
  if (!apiKey || !baseUrl) return notConfiguredProvider();
  const model = env.AI_MODEL?.trim() || DEFAULT_AI_MODEL;
  return createOpenAiCompatibleProvider({ apiKey, baseUrl, model });
}
