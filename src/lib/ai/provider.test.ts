import { describe, it, expect, vi, afterEach } from "vitest";
import fc from "fast-check";
import {
  AI_CANCELLED_MESSAGE,
  AI_NOT_CONFIGURED_MESSAGE,
  AI_TIMEOUT_MESSAGE,
  AI_UNAVAILABLE_MESSAGE,
  createAiProviderFromEnv,
  createOpenAiCompatibleProvider,
} from "./provider";
import { AiProviderError } from "./types";

const API_KEY = "sk-SENTINEL-key-1234567890";
const SECRET_BODY = "SECRET-RESPONSE-TEXT-xyz";
const BASE = "https://ai.example.com/v1";

interface Call {
  url: string;
  init: RequestInit;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
}

function completion(content: unknown): unknown {
  return { choices: [{ message: { role: "assistant", content } }] };
}

function fakeFetch(respond: (call: Call) => Promise<Response> | Response): {
  fetchImpl: typeof fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const call: Call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return respond(call);
  };
  return { fetchImpl, calls };
}

/** A fetch that never resolves but rejects when its signal aborts. */
function hangingFetch(): typeof fetch {
  return (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
}

function make(fetchImpl: typeof fetch, extra: { baseUrl?: string; timeoutMs?: number } = {}) {
  return createOpenAiCompatibleProvider({
    apiKey: API_KEY,
    baseUrl: extra.baseUrl ?? BASE,
    model: "test-model",
    fetchImpl,
    timeoutMs: extra.timeoutMs,
  });
}

async function failure(promise: Promise<string>): Promise<AiProviderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AiProviderError);
    return error as AiProviderError;
  }
  throw new Error("expected the call to fail");
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createOpenAiCompatibleProvider: request shape", () => {
  it("posts to {baseUrl}/chat/completions with auth headers and the chat body", async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse(completion("ok")));
    await make(fetchImpl).complete({ system: "SYS", user: "USER", maxTokens: 256 });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/chat/completions`);
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers).toEqual({
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      model: "test-model",
      messages: [
        { role: "system", content: "SYS" },
        { role: "user", content: "USER" },
      ],
      max_tokens: 256,
      temperature: 0.3,
    });
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("omits max_tokens when undefined", async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse(completion("ok")));
    await make(fetchImpl).complete({ system: "s", user: "u" });
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    expect("max_tokens" in body).toBe(false);
  });

  it("tolerates trailing slashes in the base URL", async () => {
    for (const baseUrl of [`${BASE}/`, `${BASE}///`]) {
      const { fetchImpl, calls } = fakeFetch(() => jsonResponse(completion("ok")));
      await make(fetchImpl, { baseUrl }).complete({ system: "s", user: "u" });
      expect(calls[0].url).toBe(`${BASE}/chat/completions`);
    }
  });
});

describe("createOpenAiCompatibleProvider: responses", () => {
  it("returns the trimmed content", async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 40 }), async (inner) => {
        fc.pre(inner.trim().length > 0);
        const { fetchImpl } = fakeFetch(() => jsonResponse(completion(`  \n${inner}\t `)));
        const out = await make(fetchImpl).complete({ system: "s", user: "u" });
        expect(out).toBe(inner.trim());
      }),
      { numRuns: 100 }
    );
  });

  it.each([401, 429, 500, 503, 400])("status %i is unavailable", async (status) => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({ error: SECRET_BODY }, status));
    const error = await failure(make(fetchImpl).complete({ system: "s", user: "u" }));
    expect(error.kind).toBe("unavailable");
    expect(error.message).toBe(AI_UNAVAILABLE_MESSAGE);
  });

  it("a network error is unavailable", async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new TypeError(`connect failed for ${API_KEY} ${SECRET_BODY}`);
    };
    const error = await failure(make(fetchImpl).complete({ system: "s", user: "u" }));
    expect(error.kind).toBe("unavailable");
    expect(error.message).toBe(AI_UNAVAILABLE_MESSAGE);
  });

  it.each([
    ["invalid JSON", `not json ${SECRET_BODY}`],
    ["a JSON non-object", "42"],
    ["null", "null"],
    ["no choices", JSON.stringify({ note: SECRET_BODY })],
    ["empty choices", JSON.stringify({ choices: [] })],
    ["no message", JSON.stringify({ choices: [{}] })],
    ["non-string content", JSON.stringify(completion(123))],
    ["null content", JSON.stringify(completion(null))],
    ["empty content", JSON.stringify(completion(""))],
    ["whitespace-only content", JSON.stringify(completion("  \n "))],
  ])("%s is unavailable", async (_name, body) => {
    const { fetchImpl } = fakeFetch(() => jsonResponse(body));
    const error = await failure(make(fetchImpl).complete({ system: "s", user: "u" }));
    expect(error.kind).toBe("unavailable");
    expect(error.message).toBe(AI_UNAVAILABLE_MESSAGE);
  });

  it("never leaks the key, the request body or the response text in error messages", async () => {
    const cases: Array<() => Response | Promise<Response>> = [
      () => jsonResponse({ error: SECRET_BODY }, 500),
      () => jsonResponse(`garbage ${SECRET_BODY} ${API_KEY}`),
      () => jsonResponse({ choices: [{ message: { content: "" } }], extra: SECRET_BODY }),
      () => {
        throw new Error(`${API_KEY} ${SECRET_BODY} PROMPT-TEXT`);
      },
    ];
    for (const respond of cases) {
      const { fetchImpl } = fakeFetch(respond);
      const error = await failure(make(fetchImpl).complete({ system: "s", user: "PROMPT-TEXT" }));
      for (const text of [error.message, error.name, String(error.stack ?? "").split("\n")[0]]) {
        expect(text).not.toContain(API_KEY);
        expect(text).not.toContain(SECRET_BODY);
        expect(text).not.toContain("PROMPT-TEXT");
      }
    }
  });

  it("does not log anything", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined)
    );
    const ok = fakeFetch(() => jsonResponse(completion("fine")));
    await make(ok.fetchImpl).complete({ system: "s", user: "u" });
    const bad = fakeFetch(() => jsonResponse("x", 500));
    await failure(make(bad.fetchImpl).complete({ system: "s", user: "u" }));
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });
});

describe("createOpenAiCompatibleProvider: timeout and abort (R18.10)", () => {
  it("times out when no response arrives, with the R18.10 message", async () => {
    const error = await failure(
      make(hangingFetch(), { timeoutMs: 20 }).complete({ system: "s", user: "u" })
    );
    expect(error.kind).toBe("timeout");
    expect(error.message).toBe(AI_TIMEOUT_MESSAGE);
    expect(error.message).toBe("The AI did not respond in time.");
  });

  it("times out when the body stalls after the headers", async () => {
    const stalled = {
      ok: true,
      status: 200,
      text: () => new Promise<string>(() => undefined),
    } as unknown as Response;
    const { fetchImpl } = fakeFetch(() => stalled);
    const error = await failure(make(fetchImpl, { timeoutMs: 20 }).complete({ system: "s", user: "u" }));
    expect(error.kind).toBe("timeout");
    expect(error.message).toBe(AI_TIMEOUT_MESSAGE);
  });

  it("uses the 30 second default and clears the timer on timeout", async () => {
    vi.useFakeTimers();
    const provider = createOpenAiCompatibleProvider({
      apiKey: API_KEY,
      baseUrl: BASE,
      model: "m",
      fetchImpl: hangingFetch(),
    });
    const pending = failure(provider.complete({ system: "s", user: "u" }));
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    const error = await pending;
    expect(error.kind).toBe("timeout");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the timer on success and on failure", async () => {
    vi.useFakeTimers();
    const good = fakeFetch(() => jsonResponse(completion("ok")));
    await make(good.fetchImpl).complete({ system: "s", user: "u" });
    expect(vi.getTimerCount()).toBe(0);

    const bad = fakeFetch(() => jsonResponse("{}", 500));
    await failure(make(bad.fetchImpl).complete({ system: "s", user: "u" }));
    expect(vi.getTimerCount()).toBe(0);

    const broken = fakeFetch(() => jsonResponse("not json"));
    await failure(make(broken.fetchImpl).complete({ system: "s", user: "u" }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a caller abort mid-request is unavailable (cancelled) and clears the timer", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const pending = failure(
      make(hangingFetch()).complete({ system: "s", user: "u", signal: controller.signal })
    );
    controller.abort();
    const error = await pending;
    expect(error.kind).toBe("unavailable");
    expect(error.message).toBe(AI_CANCELLED_MESSAGE);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("an already-aborted caller signal fails without calling fetch", async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse(completion("ok")));
    const controller = new AbortController();
    controller.abort();
    const error = await failure(
      make(fetchImpl).complete({ system: "s", user: "u", signal: controller.signal })
    );
    expect(error.kind).toBe("unavailable");
    expect(error.message).toBe(AI_CANCELLED_MESSAGE);
    expect(calls).toHaveLength(0);
  });

  it("a caller abort while the body is being read is cancelled, not a timeout", async () => {
    const stalled = {
      ok: true,
      status: 200,
      text: () => new Promise<string>(() => undefined),
    } as unknown as Response;
    const { fetchImpl } = fakeFetch(() => stalled);
    const controller = new AbortController();
    const pending = failure(
      make(fetchImpl).complete({ system: "s", user: "u", signal: controller.signal })
    );
    setTimeout(() => controller.abort(), 5);
    const error = await pending;
    expect(error.kind).toBe("unavailable");
    expect(error.message).toBe(AI_CANCELLED_MESSAGE);
  });
});

describe("createAiProviderFromEnv", () => {
  it.each([
    ["no variables", {}],
    ["missing key", { AI_API_BASE_URL: BASE }],
    ["missing base URL", { AI_API_KEY: API_KEY }],
    ["blank key", { AI_API_KEY: "   ", AI_API_BASE_URL: BASE }],
    ["blank base URL", { AI_API_KEY: API_KEY, AI_API_BASE_URL: " " }],
  ])("%s: complete() fails with 'not configured' and never calls fetch", async (_name, env) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const error = await failure(createAiProviderFromEnv(env).complete({ system: "s", user: "u" }));
      expect(error.kind).toBe("unavailable");
      expect(error.message).toBe(AI_NOT_CONFIGURED_MESSAGE);
      expect(error.message).toBe("The AI service is not configured.");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("uses the env key, base URL and the default model gpt-4o-mini", async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse(completion("hello")));
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(fetchImpl);
    try {
      const provider = createAiProviderFromEnv({ AI_API_KEY: API_KEY, AI_API_BASE_URL: `${BASE}/` });
      await expect(provider.complete({ system: "s", user: "u" })).resolves.toBe("hello");
      expect(calls[0].url).toBe(`${BASE}/chat/completions`);
      expect(calls[0].init.headers).toEqual({
        Authorization: `Bearer ${API_KEY}`,
        "Content-Type": "application/json",
      });
      expect((JSON.parse(String(calls[0].init.body)) as { model: string }).model).toBe("gpt-4o-mini");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("uses AI_MODEL when set", async () => {
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse(completion("hello")));
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(fetchImpl);
    try {
      const provider = createAiProviderFromEnv({
        AI_API_KEY: API_KEY,
        AI_API_BASE_URL: BASE,
        AI_MODEL: "custom-model",
      });
      await provider.complete({ system: "s", user: "u" });
      expect((JSON.parse(String(calls[0].init.body)) as { model: string }).model).toBe("custom-model");
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
