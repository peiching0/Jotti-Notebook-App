import { describe, it, expect, vi, afterEach } from "vitest";
import fc from "fast-check";
import { type Result, ok, err } from "@/lib/core/result";
import {
  AI_INPUT_MAX,
  AI_TOOLS,
  AiProviderError,
  type AiCompletionRequest,
  type AiProvider,
  type AiResult,
  type AiTool,
} from "@/lib/ai/types";
import { createAiService, type AiPageReader, type AiServiceDeps } from "./service";

// ---------------------------------------------------------------------------
// Fakes (the real src/lib/ai modules are not imported)
// ---------------------------------------------------------------------------

const ME = "student-me";
const OTHER = "student-other";

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

/** The documented gate rule: trimmed length within [1, 100,000]. */
function fakeGate(raw: unknown): Result<string> {
  if (typeof raw !== "string") return err("validation", "non-empty input is required", "input");
  const text = raw.trim();
  if (text.length === 0) return err("validation", "non-empty input is required", "input");
  if (text.length > AI_INPUT_MAX) {
    return err("validation", "The input is limited to 100,000 characters.", "input");
  }
  return ok(text);
}

const CANNED: Record<AiTool, AiResult> = {
  summarize: { tool: "summarize", keyPoints: ["a", "b"] },
  organize: {
    tool: "organize",
    subject: "Biology",
    categories: ["cells"],
    tags: ["bio"],
    structuredMarkdown: "# Cells",
  },
  flashcards: { tool: "flashcards", cards: [{ front: "Q", back: "A" }] },
  quiz: {
    tool: "quiz",
    questions: [{ question: "Q?", choices: ["x", "y"], answerIndex: 0, explanation: "because" }],
  },
  reading: {
    tool: "reading",
    arguments: ["arg"],
    concepts: ["c"],
    definitions: [{ term: "t", meaning: "m" }],
    takeaways: ["k"],
  },
  explain: { tool: "explain", explanation: "Simply put..." },
};

function fakeParse(tool: AiTool, raw: string): Result<AiResult> {
  try {
    const value = JSON.parse(raw) as AiResult;
    return value.tool === tool
      ? ok(value)
      : err("service_unavailable", "The AI service could not complete the request. Your content was not changed.");
  } catch {
    return err("service_unavailable", "The AI service could not complete the request. Your content was not changed.");
  }
}

/** The "stored content" the AI service must never touch. */
interface Store {
  pages: Record<string, { owner: string; text: string; subjectId: string | null; tagIds: string[] }>;
  subjects: string[];
  tags: string[];
  decks: { name: string; cards: string[] }[];
}

function makeStore(): Store {
  return {
    pages: {
      [uuid(1)]: { owner: ME, text: "my notes", subjectId: null, tagIds: [] },
      [uuid(2)]: { owner: OTHER, text: "their notes", subjectId: null, tagIds: [] },
    },
    subjects: ["Maths"],
    tags: ["exam"],
    decks: [{ name: "Deck", cards: ["front/back"] }],
  };
}

/** Read-only page reader over the fake store: owner only, like the real one. */
function fakeReader(store: Store, mode: "ok" | "error" = "ok"): AiPageReader {
  return {
    async readOwnedPageText(pageId) {
      if (mode === "error") return { status: "error" };
      const page = store.pages[pageId];
      if (!page || page.owner !== ME) return { status: "not_accessible" };
      return { status: "ok", text: page.text };
    },
  };
}

interface Spy {
  provider: AiProvider;
  calls: AiCompletionRequest[];
}

function spyProvider(behave: (request: AiCompletionRequest) => Promise<string>): Spy {
  const calls: AiCompletionRequest[] = [];
  return {
    calls,
    provider: {
      complete(request) {
        calls.push(request);
        return behave(request);
      },
    },
  };
}

const cannedProvider = (tool: AiTool) =>
  spyProvider(async () => JSON.stringify(CANNED[tool]));

function makeDeps(
  provider: AiProvider,
  reader: AiPageReader,
  overrides: Partial<AiServiceDeps> = {}
): AiServiceDeps & { prompts: { tool: AiTool; text: string }[] } {
  const prompts: { tool: AiTool; text: string }[] = [];
  return {
    provider,
    pages: reader,
    checkAiInput: fakeGate,
    buildPrompt(tool, input) {
      prompts.push({ tool, text: input.text });
      return { system: `system:${tool}`, user: input.text, maxTokens: 100 };
    },
    parseToolOutput: fakeParse,
    prompts,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Property 32
// ---------------------------------------------------------------------------

// Feature: student-digital-notebook, Property 32: AI input gate without side effects
// Validates: Requirements 18.12, 18.13, 18.14
describe("Property 32: AI input gate without side effects", () => {
  const whitespace = fc.array(fc.constantFrom(" ", "\n", "\t", "\u00a0", "\r"), { maxLength: 6 }).map((a) => a.join(""));
  const coreLength = fc.constantFrom(0, 1, 2, 50, 99_999, 100_000, 100_001, 100_050);

  const padded = fc
    .record({ lead: whitespace, core: coreLength, trail: whitespace })
    .map(({ lead, core, trail }) => `${lead}${"x".repeat(core)}${trail}`);
  const anyText = fc.oneof(padded, fc.string({ maxLength: 40 }), whitespace);

  type Source =
    | { kind: "text"; text: string }
    | { kind: "page"; pageId: string; ownership: "owned" | "other" | "missing" | "malformed"; pageText: string };

  const source: fc.Arbitrary<Source> = fc.oneof(
    anyText.map((text): Source => ({ kind: "text", text })),
    fc
      .record({
        ownership: fc.constantFrom<"owned" | "other" | "missing" | "malformed">(
          "owned",
          "other",
          "missing",
          "malformed"
        ),
        pageText: anyText,
      })
      .map(({ ownership, pageText }): Source => ({
        kind: "page",
        ownership,
        pageText,
        pageId:
          ownership === "owned"
            ? uuid(1)
            : ownership === "other"
              ? uuid(2)
              : ownership === "missing"
                ? uuid(99)
                : "not-a-uuid",
      }))
  );

  it("calls the provider iff the trimmed input is 1-100,000 characters and a page source is owned", async () => {
    await fc.assert(
      fc.asyncProperty(source, fc.constantFrom(...AI_TOOLS), async (src, tool) => {
        const store = makeStore();
        store.pages[uuid(1)].text = src.kind === "page" && src.ownership === "owned" ? src.pageText : "my notes";
        const before = JSON.stringify(store);
        const spy = cannedProvider(tool);
        const service = createAiService(makeDeps(spy.provider, fakeReader(store)));

        const result =
          src.kind === "text"
            ? await service.run(tool, { text: src.text })
            : await service.run(tool, { pageId: src.pageId });

        const text = src.kind === "text" ? src.text : src.pageText;
        const accessible = src.kind === "text" || src.ownership === "owned";
        const trimmedLength = text.trim().length;
        const lengthOk = trimmedLength >= 1 && trimmedLength <= AI_INPUT_MAX;

        if (accessible && lengthOk) {
          expect(spy.calls).toHaveLength(1);
          expect(result.ok).toBe(true);
        } else {
          expect(spy.calls).toHaveLength(0);
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.code).toBe(accessible ? "validation" : "not_authorized");
            if (!accessible) expect(result.error.message).toBe("That page is not accessible.");
          }
        }
        // The AI service has no write port: the store is untouched either way.
        expect(JSON.stringify(store)).toBe(before);
      }),
      { numRuns: 120 }
    );
  });

  it("handles the boundary lengths 100,000 and 100,001 as the gate documents", async () => {
    for (const [length, accepted] of [
      [1, true],
      [AI_INPUT_MAX, true],
      [AI_INPUT_MAX + 1, false],
    ] as const) {
      const spy = cannedProvider("summarize");
      const service = createAiService(makeDeps(spy.provider, fakeReader(makeStore())));
      const result = await service.run("summarize", { text: ` \n${"a".repeat(length)}\t ` });
      expect(result.ok).toBe(accepted);
      expect(spy.calls).toHaveLength(accepted ? 1 : 0);
      if (!result.ok) {
        expect(result.error.code).toBe("validation");
        expect(result.error.message).toContain("100,000");
      }
    }
  });

  it("rejects empty and whitespace-only text with a non-empty-input validation error", async () => {
    for (const text of ["", " ", "\n\t  \r\n"]) {
      const spy = cannedProvider("summarize");
      const service = createAiService(makeDeps(spy.provider, fakeReader(makeStore())));
      const result = await service.run("summarize", { text });
      expect(result).toEqual({
        ok: false,
        error: { code: "validation", message: "non-empty input is required", field: "input" },
      });
      expect(spy.calls).toHaveLength(0);
    }
  });

  it("returns the gate error unchanged for a page whose text is empty", async () => {
    const store = makeStore();
    store.pages[uuid(1)].text = "  \n ";
    const spy = cannedProvider("summarize");
    const service = createAiService(makeDeps(spy.provider, fakeReader(store)));
    const result = await service.run("summarize", { pageId: uuid(1) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation");
    expect(spy.calls).toHaveLength(0);
  });

  it("does not call the provider when the page reader fails, and reports the AI service as unavailable", async () => {
    const spy = cannedProvider("summarize");
    const service = createAiService(makeDeps(spy.provider, fakeReader(makeStore(), "error")));
    const result = await service.run("summarize", { pageId: uuid(1) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("service_unavailable");
    expect(spy.calls).toHaveLength(0);
  });

  it("does not call the page reader for pasted text, nor read a page when text is also given", async () => {
    const reads: string[] = [];
    const reader: AiPageReader = {
      async readOwnedPageText(pageId) {
        reads.push(pageId);
        return { status: "ok", text: "x" };
      },
    };
    const spy = cannedProvider("summarize");
    const service = createAiService(makeDeps(spy.provider, reader));
    expect((await service.run("summarize", { text: "hello" })).ok).toBe(true);
    expect(reads).toHaveLength(0);

    const both = await service.run("summarize", { pageId: uuid(1), text: "hello" });
    expect(both).toEqual({
      ok: false,
      error: { code: "validation", message: "Choose a page or paste some text.", field: "input" },
    });
    expect(reads).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Property 33
// ---------------------------------------------------------------------------

// Feature: student-digital-notebook, Property 33: AI failure leaves content unchanged
// Validates: Requirements 18.10, 18.11
describe("Property 33: AI failure leaves content unchanged", () => {
  const TIMEOUT_MS = 20;
  const TIMEOUT_MESSAGE = "The AI did not respond in time. Your content was not changed.";
  const UNAVAILABLE_MESSAGE =
    "The AI service could not complete the request. Your content was not changed.";

  type Mode = "hang" | "hang-ignoring-signal" | "timeout-error" | "unavailable" | "generic" | "unusable";

  function failingProvider(mode: Mode): Spy {
    return spyProvider((request) => {
      switch (mode) {
        case "hang":
          // Never resolves until aborted.
          return new Promise<string>((_resolve, reject) => {
            request.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          });
        case "hang-ignoring-signal":
          return new Promise<string>(() => undefined);
        case "timeout-error":
          return Promise.reject(new AiProviderError("timeout", "slow"));
        case "unavailable":
          return Promise.reject(new AiProviderError("unavailable", "down"));
        case "generic":
          return Promise.reject(new Error("boom"));
        case "unusable":
          return Promise.resolve("this is not json");
      }
    });
  }

  const expected = (mode: Mode) =>
    mode === "hang" || mode === "hang-ignoring-signal" || mode === "timeout-error"
      ? { code: "timeout", message: TIMEOUT_MESSAGE }
      : { code: "service_unavailable", message: UNAVAILABLE_MESSAGE };

  const mode = fc.constantFrom<Mode>(
    "hang",
    "hang-ignoring-signal",
    "timeout-error",
    "unavailable",
    "generic",
    "unusable"
  );

  it("returns the right error, leaves stored content byte-for-byte unchanged and clears the timer", async () => {
    vi.useFakeTimers();
    await fc.assert(
      fc.asyncProperty(
        mode,
        fc.constantFrom(...AI_TOOLS),
        fc.oneof(
          fc.string({ minLength: 1, maxLength: 30 }).filter((s) => s.trim().length > 0).map((text) => ({ text })),
          fc.constant({ pageId: uuid(1) })
        ),
        async (failure, tool, input) => {
          const store = makeStore();
          const before = JSON.stringify(store);
          const spy = failingProvider(failure);
          const service = createAiService(
            makeDeps(spy.provider, fakeReader(store), { timeoutMs: TIMEOUT_MS })
          );

          const pending = service.run(tool, input);
          if (failure === "hang" || failure === "hang-ignoring-signal") {
            await vi.advanceTimersByTimeAsync(TIMEOUT_MS + 1);
          }
          const result = await pending;

          expect(spy.calls).toHaveLength(1);
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.code).toBe(expected(failure).code);
            expect(result.error.message).toBe(expected(failure).message);
          }
          expect(JSON.stringify(store)).toBe(before);
          expect(vi.getTimerCount()).toBe(0);
        }
      ),
      { numRuns: 60 }
    );
  });

  it("stops waiting after timeoutMs with real timers and aborts the provider", async () => {
    const store = makeStore();
    const before = JSON.stringify(store);
    let aborted = false;
    const spy = spyProvider(
      (request) =>
        new Promise<string>(() => {
          request.signal?.addEventListener("abort", () => {
            aborted = true;
          });
        })
    );
    const service = createAiService(makeDeps(spy.provider, fakeReader(store), { timeoutMs: 20 }));
    const started = Date.now();
    const result = await service.run("summarize", { text: "some notes" });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result).toEqual({
      ok: false,
      error: { code: "timeout", message: TIMEOUT_MESSAGE, field: undefined },
    });
    expect(aborted).toBe(true);
    expect(JSON.stringify(store)).toBe(before);
  });

  it("clears the timer after a successful call too", async () => {
    vi.useFakeTimers();
    const spy = cannedProvider("summarize");
    const service = createAiService(makeDeps(spy.provider, fakeReader(makeStore())));
    const result = await service.run("summarize", { text: "notes" });
    expect(result.ok).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses 30 seconds by default", async () => {
    vi.useFakeTimers();
    const spy = failingProvider("hang-ignoring-signal");
    const service = createAiService(makeDeps(spy.provider, fakeReader(makeStore())));
    let settled = false;
    const pending = service.run("summarize", { text: "notes" }).then((r) => {
      settled = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    const result = await pending;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("timeout");
  });

  it("reports a parser error unchanged", async () => {
    const spy = spyProvider(async () => "{}");
    const service = createAiService(
      makeDeps(spy.provider, fakeReader(makeStore()), {
        parseToolOutput: () => err("service_unavailable", "parser says no", "output"),
      })
    );
    const result = await service.run("quiz", { text: "notes" });
    expect(result).toEqual({
      ok: false,
      error: { code: "service_unavailable", message: "parser says no", field: "output" },
    });
  });
});

// ---------------------------------------------------------------------------
// The six tools
// ---------------------------------------------------------------------------

describe("AI tools (mocked provider)", () => {
  it.each([...AI_TOOLS])("%s returns a well-formed result and builds the prompt from the trimmed text", async (tool) => {
    const spy = cannedProvider(tool);
    const deps = makeDeps(spy.provider, fakeReader(makeStore()));
    const service = createAiService(deps);

    const result = await service.run(tool, { text: "  \n Photosynthesis turns light into sugar. \t" });

    expect(result).toEqual({ ok: true, value: CANNED[tool] });
    expect(deps.prompts).toEqual([{ tool, text: "Photosynthesis turns light into sugar." }]);
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0]).toMatchObject({
      system: `system:${tool}`,
      user: "Photosynthesis turns light into sugar.",
      maxTokens: 100,
    });
    expect(spy.calls[0].signal).toBeInstanceOf(AbortSignal);
  });

  it("runs a tool over an owned page's text", async () => {
    const spy = cannedProvider("explain");
    const deps = makeDeps(spy.provider, fakeReader(makeStore()));
    const result = await createAiService(deps).run("explain", { pageId: uuid(1) });
    expect(result.ok).toBe(true);
    expect(deps.prompts).toEqual([{ tool: "explain", text: "my notes" }]);
  });

  it("rejects both pageId and text, and neither", async () => {
    const spy = cannedProvider("summarize");
    const service = createAiService(makeDeps(spy.provider, fakeReader(makeStore())));
    for (const input of [{ pageId: uuid(1), text: "x" }, {}, { pageId: null, text: undefined }]) {
      const result = await service.run("summarize", input);
      expect(result).toEqual({
        ok: false,
        error: { code: "validation", message: "Choose a page or paste some text.", field: "input" },
      });
    }
    expect(spy.calls).toHaveLength(0);
  });

  it("rejects an unknown tool without calling anything", async () => {
    const spy = cannedProvider("summarize");
    const deps = makeDeps(spy.provider, {
      readOwnedPageText: () => {
        throw new Error("reader must not be called");
      },
    });
    const gate = vi.fn(fakeGate);
    const service = createAiService({ ...deps, checkAiInput: gate });
    for (const tool of ["translate", "", undefined, null, 5, "SUMMARIZE"]) {
      const result = await service.run(tool, { text: "notes" });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("validation");
        expect(result.error.field).toBe("tool");
      }
    }
    expect(spy.calls).toHaveLength(0);
    expect(deps.prompts).toHaveLength(0);
    expect(gate).not.toHaveBeenCalled();
  });
});
