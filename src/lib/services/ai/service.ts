/**
 * AI_Assistant service: runs one AI tool over a page or pasted text.
 *
 * Requirements: 18.1, 18.2, 18.4, 18.6-18.8, 18.10-18.14.
 *
 *   - the input is gated before the provider is ever called: a missing,
 *     both-given, empty, over-long or inaccessible input is rejected and the
 *     provider is not called (R18.12-R18.14)
 *   - a page source must be owned by the signed-in student (R18.14)
 *   - the provider is abandoned after `timeoutMs` (R18.10) and any provider
 *     failure becomes an error (R18.11)
 *   - this service has NO write access: running a tool cannot change stored
 *     content (R18.10, R18.11). Accepting a result is the job of apply.ts.
 *
 * The provider, the page reader and the pure prompt / gate / parse modules
 * are injected, so this module has no I/O of its own.
 */

import { type Result, ok, err } from "@/lib/core/result";
import {
  type AiInput,
  type AiProvider,
  type AiResult,
  type AiTool,
  AI_TIMEOUT_MS,
  AiProviderError,
  isAiTool,
} from "@/lib/ai/types";
import { isUuid } from "@/lib/services/organization/service";

/** Reads the visible text of a page, only when the signed-in student owns it. */
export interface AiPageReader {
  readOwnedPageText(
    pageId: string
  ): Promise<{ status: "ok"; text: string } | { status: "not_accessible" } | { status: "error" }>;
}

export interface AiServiceDeps {
  provider: AiProvider;
  pages: AiPageReader;
  /** Trims and validates the input (1-100,000 characters); returns the trimmed text. */
  checkAiInput(raw: unknown): Result<string>;
  buildPrompt(
    tool: AiTool,
    input: { text: string }
  ): { system: string; user: string; maxTokens: number };
  parseToolOutput(tool: AiTool, raw: string): Result<AiResult>;
  /** Second line of defence behind the provider's own timeout. Default 30,000. */
  timeoutMs?: number;
}

export const NOT_ACCESSIBLE_MESSAGE = "That page is not accessible.";
export const TIMEOUT_MESSAGE = "The AI did not respond in time. Your content was not changed.";
export const UNAVAILABLE_MESSAGE =
  "The AI service could not complete the request. Your content was not changed.";
export const CHOOSE_INPUT_MESSAGE = "Choose a page or paste some text.";

const isProvided = (value: unknown) => value !== undefined && value !== null;

export function createAiService(deps: AiServiceDeps) {
  const timeoutMs = deps.timeoutMs ?? AI_TIMEOUT_MS;

  /** The text to run the tool on, or the error to return instead. */
  async function resolveText(input: AiInput | undefined): Promise<Result<unknown>> {
    const raw: { pageId?: unknown; text?: unknown } =
      typeof input === "object" && input !== null ? input : {};
    const hasPage = isProvided(raw.pageId);
    const hasText = isProvided(raw.text);
    if (hasPage === hasText) return err("validation", CHOOSE_INPUT_MESSAGE, "input");

    if (hasText) {
      if (typeof raw.text !== "string") {
        return err("validation", CHOOSE_INPUT_MESSAGE, "input");
      }
      return ok(raw.text);
    }

    const pageId = raw.pageId;
    if (typeof pageId !== "string" || !isUuid(pageId)) {
      return err("not_authorized", NOT_ACCESSIBLE_MESSAGE, "pageId");
    }
    let page: Awaited<ReturnType<AiPageReader["readOwnedPageText"]>>;
    try {
      page = await deps.pages.readOwnedPageText(pageId);
    } catch {
      return err("service_unavailable", UNAVAILABLE_MESSAGE);
    }
    if (page.status === "not_accessible") {
      return err("not_authorized", NOT_ACCESSIBLE_MESSAGE, "pageId");
    }
    if (page.status === "error") return err("service_unavailable", UNAVAILABLE_MESSAGE);
    return ok(page.text);
  }

  /** Calls the provider, giving up after `timeoutMs`. Never throws. */
  async function callProvider(prompt: {
    system: string;
    user: string;
    maxTokens: number;
  }): Promise<Result<string>> {
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new AiProviderError("timeout", "The AI did not respond in time."));
        controller.abort();
      }, timeoutMs);
    });
    // The provider may settle first; the rejection is then intentionally unused.
    deadline.catch(() => undefined);

    try {
      const raw = await Promise.race([
        deps.provider.complete({
          system: prompt.system,
          user: prompt.user,
          maxTokens: prompt.maxTokens,
          signal: controller.signal,
        }),
        deadline,
      ]);
      if (typeof raw !== "string") return err("service_unavailable", UNAVAILABLE_MESSAGE);
      return ok(raw);
    } catch (error) {
      if (timedOut || (error instanceof AiProviderError && error.kind === "timeout")) {
        return err("timeout", TIMEOUT_MESSAGE);
      }
      return err("service_unavailable", UNAVAILABLE_MESSAGE);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  return {
    /**
     * R18.1, R18.2, R18.4, R18.6-R18.8, R18.10-R18.14. Exactly one of
     * `pageId` / `text` must be given. Nothing is stored.
     */
    async run(tool: unknown, input: { pageId?: unknown; text?: unknown }): Promise<Result<AiResult>> {
      if (!isAiTool(tool)) return err("validation", "Choose an AI tool.", "tool");

      const source = await resolveText(input as AiInput | undefined);
      if (!source.ok) return source;

      // R18.12, R18.13: the same gate for pasted text and page text.
      const gated = deps.checkAiInput(source.value);
      if (!gated.ok) return gated;

      let prompt: { system: string; user: string; maxTokens: number };
      try {
        prompt = deps.buildPrompt(tool, { text: gated.value });
      } catch {
        return err("service_unavailable", UNAVAILABLE_MESSAGE);
      }

      const raw = await callProvider(prompt);
      if (!raw.ok) return raw;

      let parsed: Result<AiResult>;
      try {
        parsed = deps.parseToolOutput(tool, raw.value);
      } catch {
        return err("service_unavailable", UNAVAILABLE_MESSAGE);
      }
      if (!parsed.ok) return parsed;
      return ok(parsed.value);
    },
  };
}

export type AiService = ReturnType<typeof createAiService>;
