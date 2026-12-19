import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { extractJson, parseToolOutput, UNUSABLE_MESSAGE } from "./parse";
import { AI_TOOLS, type AiResult, type AiTool } from "./types";

const MESSAGE = "The AI returned an answer that couldn't be used. Please try again.";

function value(tool: AiTool, raw: string): AiResult {
  const r = parseToolOutput(tool, raw);
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}: ${r.error.message}`);
  return r.value;
}

function expectUnusable(tool: AiTool, raw: string): void {
  const r = parseToolOutput(tool, raw);
  expect(r.ok).toBe(false);
  if (!r.ok) {
    expect(r.error.code).toBe("service_unavailable");
    expect(r.error.message).toBe(MESSAGE);
  }
}

describe("extractJson", () => {
  it("parses plain JSON", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('  \n{"a":[1,2]}\n ')).toEqual({ a: [1, 2] });
  });

  it("parses a ```json fenced block", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Here you go:\n```json\n{"a":"b"}\n```\nEnjoy!')).toEqual({ a: "b" });
    expect(extractJson('```\n{"a":2}\n```')).toEqual({ a: 2 });
  });

  it("finds an object wrapped in prose", () => {
    expect(extractJson('Sure! {"a":1} Hope that helps.')).toEqual({ a: 1 });
  });

  it("handles nested braces and braces inside strings", () => {
    expect(extractJson('text {"a":{"b":{"c":1}}} tail')).toEqual({ a: { b: { c: 1 } } });
    expect(extractJson('x {"a":"}{ \\" }","b":2} y')).toEqual({ a: "}{ \" }", b: 2 });
  });

  it("returns the first balanced object when there are two", () => {
    expect(extractJson('one {"a":1} two {"b":2}')).toEqual({ a: 1 });
  });

  it("skips an unparseable brace group and finds a later object", () => {
    expect(extractJson('{not json} then {"a":1}')).toEqual({ a: 1 });
  });

  it("returns null for garbage", () => {
    expect(extractJson("")).toBeNull();
    expect(extractJson("   ")).toBeNull();
    expect(extractJson("no json here")).toBeNull();
    expect(extractJson("{ unbalanced")).toBeNull();
    expect(extractJson("{'a': 1}")).toBeNull();
  });

  it("never throws", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (s) => {
        extractJson(s);
      })
    );
  });
});

describe("parseToolOutput: happy paths", () => {
  it("summarize", () => {
    expect(value("summarize", JSON.stringify({ keyPoints: ["  One ", "Two"] }))).toEqual({
      tool: "summarize",
      keyPoints: ["One", "Two"],
    });
  });

  it("organize", () => {
    const raw = JSON.stringify({
      subject: " Biology ",
      categories: ["Science"],
      tags: ["cells", "Energy"],
      structuredMarkdown: "# Cells\n- Mitochondria",
    });
    expect(value("organize", raw)).toEqual({
      tool: "organize",
      subject: "Biology",
      categories: ["Science"],
      tags: ["cells", "Energy"],
      structuredMarkdown: "# Cells\n- Mitochondria",
    });
  });

  it("flashcards", () => {
    const raw = JSON.stringify({ cards: [{ front: " Q1 ", back: "A1" }, { front: "Q2", back: "A2" }] });
    expect(value("flashcards", raw)).toEqual({
      tool: "flashcards",
      cards: [
        { front: "Q1", back: "A1" },
        { front: "Q2", back: "A2" },
      ],
    });
  });

  it("quiz", () => {
    const raw = JSON.stringify({
      questions: [{ question: "2+2?", choices: ["3", "4", "5", "6"], answerIndex: 1, explanation: "Math" }],
    });
    expect(value("quiz", raw)).toEqual({
      tool: "quiz",
      questions: [{ question: "2+2?", choices: ["3", "4", "5", "6"], answerIndex: 1, explanation: "Math" }],
    });
  });

  it("reading", () => {
    const raw = JSON.stringify({
      arguments: ["A"],
      concepts: ["C"],
      definitions: [{ term: "T", meaning: "M" }],
      takeaways: ["K"],
    });
    expect(value("reading", raw)).toEqual({
      tool: "reading",
      arguments: ["A"],
      concepts: ["C"],
      definitions: [{ term: "T", meaning: "M" }],
      takeaways: ["K"],
    });
  });

  it("explain", () => {
    expect(value("explain", '```json\n{"explanation":" Simple. "}\n```')).toEqual({
      tool: "explain",
      explanation: "Simple.",
    });
  });

  it("exposes the unusable message constant", () => {
    expect(UNUSABLE_MESSAGE).toBe(MESSAGE);
  });
});

describe("parseToolOutput: summarize rules", () => {
  it("drops empty and non-string items, truncates and caps", () => {
    const long = "x".repeat(600);
    const items = ["", "  ", 5, null, long, ...Array.from({ length: 20 }, (_, i) => `p${i}`)];
    const r = value("summarize", JSON.stringify({ keyPoints: items }));
    if (r.tool !== "summarize") throw new Error("tool");
    expect(r.keyPoints).toHaveLength(15);
    expect(r.keyPoints[0]).toBe("x".repeat(500));
    expect(r.keyPoints[1]).toBe("p0");
  });

  it("is unusable without any key point", () => {
    expectUnusable("summarize", '{"keyPoints":[]}');
    expectUnusable("summarize", '{"keyPoints":["  "]}');
    expectUnusable("summarize", '{"keyPoints":"text"}');
  });
});

describe("parseToolOutput: organize rules", () => {
  const base = { subject: null, categories: [], tags: [], structuredMarkdown: "# T" };

  it("normalizes subject to null when empty or not a string", () => {
    for (const subject of ["", "   ", 5, null, {}, undefined]) {
      const r = value("organize", JSON.stringify({ ...base, subject }));
      if (r.tool !== "organize") throw new Error("tool");
      expect(r.subject).toBeNull();
    }
  });

  it("caps subject, categories and tags", () => {
    const raw = JSON.stringify({
      ...base,
      subject: "s".repeat(150),
      categories: Array.from({ length: 15 }, (_, i) => `c${i}`),
      tags: Array.from({ length: 15 }, (_, i) => `t${i}`),
    });
    const r = value("organize", raw);
    if (r.tool !== "organize") throw new Error("tool");
    expect(r.subject).toBe("s".repeat(100));
    expect(r.categories).toHaveLength(10);
    expect(r.tags).toHaveLength(10);
  });

  it("drops over-long tags, trims, and de-duplicates case-insensitively", () => {
    const raw = JSON.stringify({
      ...base,
      tags: ["a".repeat(51), "  Bio ", "bio", "BIO", "", "chem", 7, "a".repeat(50)],
    });
    const r = value("organize", raw);
    if (r.tool !== "organize") throw new Error("tool");
    expect(r.tags).toEqual(["Bio", "chem", "a".repeat(50)]);
  });

  it("strips fence lines and neutralizes HTML tags in structuredMarkdown", () => {
    const md = "# Title\n```js\nlet a = 1;\n```\n<script>alert(1)</script>\n- 1 < 2 and **ok**";
    const r = value("organize", JSON.stringify({ ...base, structuredMarkdown: md }));
    if (r.tool !== "organize") throw new Error("tool");
    expect(r.structuredMarkdown).not.toMatch(/```/);
    expect(r.structuredMarkdown).not.toContain("<script");
    expect(r.structuredMarkdown).not.toContain("</script");
    expect(r.structuredMarkdown).toContain("&lt;script>");
    expect(r.structuredMarkdown).toContain("1 < 2");
    expect(r.structuredMarkdown).toContain("# Title");
  });

  it("is unusable without non-empty structuredMarkdown", () => {
    expectUnusable("organize", JSON.stringify({ ...base, structuredMarkdown: "   " }));
    expectUnusable("organize", JSON.stringify({ ...base, structuredMarkdown: "```\n```" }));
    expectUnusable("organize", JSON.stringify({ ...base, structuredMarkdown: 5 }));
    expectUnusable("organize", JSON.stringify({ subject: "x", tags: ["a"] }));
    expectUnusable(
      "organize",
      JSON.stringify({ ...base, structuredMarkdown: "a".repeat(100_001) })
    );
  });
});

describe("parseToolOutput: flashcards rules", () => {
  it("drops invalid cards and keeps valid ones", () => {
    const raw = JSON.stringify({
      cards: [
        { front: "ok", back: "ok" },
        { front: "", back: "x" },
        { front: "x", back: "   " },
        { front: "f".repeat(1001), back: "x" },
        { front: "x", back: "b".repeat(1001) },
        { front: 1, back: "x" },
        "string",
        null,
        { front: "f".repeat(1000), back: "b".repeat(1000) },
      ],
    });
    const r = value("flashcards", raw);
    if (r.tool !== "flashcards") throw new Error("tool");
    expect(r.cards).toEqual([
      { front: "ok", back: "ok" },
      { front: "f".repeat(1000), back: "b".repeat(1000) },
    ]);
  });

  it("caps at 50 cards", () => {
    const cards = Array.from({ length: 80 }, (_, i) => ({ front: `q${i}`, back: `a${i}` }));
    const r = value("flashcards", JSON.stringify({ cards }));
    if (r.tool !== "flashcards") throw new Error("tool");
    expect(r.cards).toHaveLength(50);
  });

  it("is unusable without a valid card", () => {
    expectUnusable("flashcards", '{"cards":[]}');
    expectUnusable("flashcards", '{"cards":[{"front":"","back":""}]}');
    expectUnusable("flashcards", '{"cards":"nope"}');
  });
});

describe("parseToolOutput: quiz rules", () => {
  const q = (over: Record<string, unknown>) => ({
    question: "Q?",
    choices: ["a", "b", "c", "d"],
    answerIndex: 0,
    explanation: "why",
    ...over,
  });

  it("drops questions with a bad answerIndex", () => {
    const raw = JSON.stringify({
      questions: [
        q({ answerIndex: 4 }),
        q({ answerIndex: -1 }),
        q({ answerIndex: 1.5 }),
        q({ answerIndex: "1" }),
        q({ answerIndex: undefined }),
        q({ answerIndex: 3 }),
      ],
    });
    const r = value("quiz", raw);
    if (r.tool !== "quiz") throw new Error("tool");
    expect(r.questions).toHaveLength(1);
    expect(r.questions[0].answerIndex).toBe(3);
  });

  it("drops questions with fewer than 2 usable choices or an empty question", () => {
    const raw = JSON.stringify({
      questions: [
        q({ choices: ["only"] }),
        q({ choices: ["a", "", "  ", 3], answerIndex: 0 }),
        q({ question: "  " }),
        q({ choices: "abcd" }),
        q({}),
      ],
    });
    const r = value("quiz", raw);
    if (r.tool !== "quiz") throw new Error("tool");
    expect(r.questions).toHaveLength(1);
  });

  it("remaps answerIndex when unusable choices are removed before it", () => {
    const raw = JSON.stringify({
      questions: [q({ choices: ["", "x", "y", "z"], answerIndex: 2 })],
    });
    const r = value("quiz", raw);
    if (r.tool !== "quiz") throw new Error("tool");
    expect(r.questions[0].choices).toEqual(["x", "y", "z"]);
    expect(r.questions[0].answerIndex).toBe(1);
    expect(r.questions[0].choices[r.questions[0].answerIndex]).toBe("y");
  });

  it("drops a question whose correct choice is unusable", () => {
    const raw = JSON.stringify({ questions: [q({ choices: ["a", "", "c", "d"], answerIndex: 1 })] });
    expectUnusable("quiz", raw);
  });

  it("caps choices at 6, questions at 20, and defaults explanation to empty", () => {
    const many = Array.from({ length: 8 }, (_, i) => `c${i}`);
    const raw = JSON.stringify({
      questions: [
        q({ choices: many, answerIndex: 2, explanation: undefined }),
        ...Array.from({ length: 30 }, () => q({})),
      ],
    });
    const r = value("quiz", raw);
    if (r.tool !== "quiz") throw new Error("tool");
    expect(r.questions).toHaveLength(20);
    expect(r.questions[0].choices).toHaveLength(6);
    expect(r.questions[0].explanation).toBe("");
  });

  it("drops a question whose answer is beyond the first 6 choices", () => {
    const many = Array.from({ length: 8 }, (_, i) => `c${i}`);
    expectUnusable("quiz", JSON.stringify({ questions: [q({ choices: many, answerIndex: 7 })] }));
  });

  it("is unusable without a valid question", () => {
    expectUnusable("quiz", '{"questions":[]}');
    expectUnusable("quiz", '{"questions":"x"}');
  });
});

describe("parseToolOutput: reading rules", () => {
  it("caps arrays and clamps strings", () => {
    const many = Array.from({ length: 30 }, (_, i) => `i${i}`);
    const raw = JSON.stringify({
      arguments: many,
      concepts: ["c".repeat(600)],
      definitions: Array.from({ length: 30 }, (_, i) => ({ term: `t${i}`, meaning: `m${i}` })),
      takeaways: many,
    });
    const r = value("reading", raw);
    if (r.tool !== "reading") throw new Error("tool");
    expect(r.arguments).toHaveLength(15);
    expect(r.takeaways).toHaveLength(15);
    expect(r.concepts[0]).toHaveLength(500);
    expect(r.definitions).toHaveLength(20);
  });

  it("drops definitions missing a term or meaning, and truncates long ones", () => {
    const raw = JSON.stringify({
      definitions: [
        { term: "", meaning: "m" },
        { term: "t", meaning: " " },
        { term: "t".repeat(300), meaning: "m".repeat(1200) },
        "bad",
      ],
    });
    const r = value("reading", raw);
    if (r.tool !== "reading") throw new Error("tool");
    expect(r.definitions).toEqual([{ term: "t".repeat(200), meaning: "m".repeat(1000) }]);
    expect(r.arguments).toEqual([]);
  });

  it("is unusable when every section is empty", () => {
    expectUnusable("reading", '{"arguments":[],"concepts":[],"definitions":[],"takeaways":[]}');
    expectUnusable("reading", "{}");
    expectUnusable("reading", '{"arguments":"x","definitions":[{"term":"","meaning":""}]}');
  });
});

describe("parseToolOutput: explain rules", () => {
  it("truncates over-long explanations at 5000 characters", () => {
    const r = value("explain", JSON.stringify({ explanation: "e".repeat(6000) }));
    if (r.tool !== "explain") throw new Error("tool");
    expect(r.explanation).toBe("e".repeat(5000));
  });

  it("does not split a surrogate pair when truncating", () => {
    const text = "e".repeat(4999) + "😀" + "tail";
    const r = value("explain", JSON.stringify({ explanation: text }));
    if (r.tool !== "explain") throw new Error("tool");
    expect(r.explanation).toBe("e".repeat(4999));
  });

  it("is unusable when empty or not a string", () => {
    expectUnusable("explain", '{"explanation":"  "}');
    expectUnusable("explain", '{"explanation":42}');
    expectUnusable("explain", "{}");
  });
});

describe("parseToolOutput: unusable output for every tool", () => {
  for (const tool of AI_TOOLS) {
    it(`${tool}: empty object, wrong types, not JSON, JSON array, empty string`, () => {
      expectUnusable(tool, "{}");
      expectUnusable(tool, '{"unknown":true}');
      expectUnusable(tool, "this is not json at all");
      expectUnusable(tool, "[]");
      expectUnusable(tool, '[{"keyPoints":["a"]}]');
      expectUnusable(tool, "");
      expectUnusable(tool, "null");
      expectUnusable(tool, "42");
      expectUnusable(tool, '"text"');
      expectUnusable(tool, '{"keyPoints":5,"cards":5,"questions":5,"explanation":5,"structuredMarkdown":5}');
    });
  }

  it("ignores unknown fields", () => {
    const r = value("summarize", '{"keyPoints":["a"],"extra":{"x":1}}');
    expect(r).toEqual({ tool: "summarize", keyPoints: ["a"] });
  });
});

describe("parseToolOutput: invariants for arbitrary input", () => {
  it("never throws and any ok result satisfies the documented invariants", () => {
    fc.assert(
      fc.property(fc.constantFrom(...AI_TOOLS), fc.string({ maxLength: 400 }), (tool, raw) => {
        const r = parseToolOutput(tool, raw);
        if (!r.ok) {
          expect(r.error.code).toBe("service_unavailable");
          expect(r.error.message).toBe(MESSAGE);
        } else {
          expect(r.value.tool).toBe(tool);
        }
      })
    );
  });

  // Arbitrary JSON-ish values placed in each field, to exercise the validators.
  const anyJson = fc.jsonValue({ maxDepth: 3 });
  const wild = fc.oneof(
    anyJson,
    fc.string({ maxLength: 60 }),
    fc.array(fc.oneof(fc.string({ maxLength: 80 }), anyJson), { maxLength: 25 })
  );
  const longish = fc.string({ minLength: 0, maxLength: 1100 });

  function noFence(s: string): boolean {
    return !s.split("\n").some((line) => line.trimStart().startsWith("```")) && !s.includes("```");
  }

  it("organize results are well-formed", () => {
    fc.assert(
      fc.property(
        wild,
        wild,
        fc.array(fc.oneof(fc.string({ maxLength: 70 }), anyJson), { maxLength: 20 }),
        fc.oneof(fc.string({ maxLength: 200 }), anyJson),
        (subject, categories, tags, md) => {
          const r = parseToolOutput(
            "organize",
            JSON.stringify({ subject, categories, tags, structuredMarkdown: md })
          );
          if (!r.ok || r.value.tool !== "organize") return;
          const v = r.value;
          expect(v.subject === null || (v.subject.length >= 1 && v.subject.length <= 100)).toBe(true);
          expect(v.categories.length).toBeLessThanOrEqual(10);
          for (const c of v.categories) expect(c.length >= 1 && c.length <= 100).toBe(true);
          expect(v.tags.length).toBeLessThanOrEqual(10);
          const keys = v.tags.map((t) => t.toLowerCase());
          expect(new Set(keys).size).toBe(keys.length);
          for (const t of v.tags) {
            expect(t.length >= 1 && t.length <= 50).toBe(true);
            expect(t).toBe(t.trim());
          }
          expect(v.structuredMarkdown.length).toBeGreaterThan(0);
          expect(v.structuredMarkdown).toBe(v.structuredMarkdown.trim());
          expect(noFence(v.structuredMarkdown)).toBe(true);
          expect(/<[a-zA-Z/!?]/.test(v.structuredMarkdown)).toBe(false);
        }
      )
    );
  });

  it("flashcard results are well-formed", () => {
    const card = fc.oneof(
      fc.record({ front: longish, back: longish }),
      fc.record({ front: fc.string({ maxLength: 20 }), back: fc.string({ maxLength: 20 }) }),
      anyJson
    );
    fc.assert(
      fc.property(fc.array(card, { maxLength: 60 }), (cards) => {
        const r = parseToolOutput("flashcards", JSON.stringify({ cards }));
        if (!r.ok || r.value.tool !== "flashcards") return;
        expect(r.value.cards.length).toBeGreaterThanOrEqual(1);
        expect(r.value.cards.length).toBeLessThanOrEqual(50);
        for (const c of r.value.cards) {
          expect(c.front).toBe(c.front.trim());
          expect(c.back).toBe(c.back.trim());
          expect(c.front.length >= 1 && c.front.length <= 1000).toBe(true);
          expect(c.back.length >= 1 && c.back.length <= 1000).toBe(true);
        }
      })
    );
  });

  it("quiz results are well-formed", () => {
    const question = fc.oneof(
      fc.record({
        question: fc.string({ maxLength: 40 }),
        choices: fc.array(fc.oneof(fc.string({ maxLength: 30 }), anyJson), { maxLength: 9 }),
        answerIndex: fc.oneof(fc.integer({ min: -2, max: 10 }), fc.double(), anyJson),
        explanation: fc.oneof(fc.string({ maxLength: 40 }), anyJson),
      }),
      anyJson
    );
    fc.assert(
      fc.property(fc.array(question, { maxLength: 25 }), (questions) => {
        const r = parseToolOutput("quiz", JSON.stringify({ questions }));
        if (!r.ok || r.value.tool !== "quiz") return;
        expect(r.value.questions.length).toBeGreaterThanOrEqual(1);
        expect(r.value.questions.length).toBeLessThanOrEqual(20);
        for (const q of r.value.questions) {
          expect(q.question.length >= 1 && q.question.length <= 500).toBe(true);
          expect(q.choices.length >= 2 && q.choices.length <= 6).toBe(true);
          for (const c of q.choices) expect(c.length >= 1 && c.length <= 300).toBe(true);
          expect(Number.isInteger(q.answerIndex)).toBe(true);
          expect(q.answerIndex).toBeGreaterThanOrEqual(0);
          expect(q.answerIndex).toBeLessThan(q.choices.length);
          expect(typeof q.explanation).toBe("string");
        }
      })
    );
  });

  it("summary, reading and explain results are well-formed", () => {
    fc.assert(
      fc.property(wild, wild, wild, wild, (a, b, c, d) => {
        const s = parseToolOutput("summarize", JSON.stringify({ keyPoints: a }));
        if (s.ok && s.value.tool === "summarize") {
          expect(s.value.keyPoints.length >= 1 && s.value.keyPoints.length <= 15).toBe(true);
          for (const p of s.value.keyPoints) expect(p.length >= 1 && p.length <= 500).toBe(true);
        }
        const rd = parseToolOutput(
          "reading",
          JSON.stringify({ arguments: a, concepts: b, definitions: c, takeaways: d })
        );
        if (rd.ok && rd.value.tool === "reading") {
          const v = rd.value;
          expect(v.arguments.length + v.concepts.length + v.definitions.length + v.takeaways.length).toBeGreaterThan(0);
          for (const list of [v.arguments, v.concepts, v.takeaways]) {
            expect(list.length).toBeLessThanOrEqual(15);
            for (const x of list) expect(x.length >= 1 && x.length <= 500).toBe(true);
          }
          expect(v.definitions.length).toBeLessThanOrEqual(20);
          for (const def of v.definitions) {
            expect(def.term.length >= 1 && def.term.length <= 200).toBe(true);
            expect(def.meaning.length >= 1 && def.meaning.length <= 1000).toBe(true);
          }
        }
        const ex = parseToolOutput("explain", JSON.stringify({ explanation: a }));
        if (ex.ok && ex.value.tool === "explain") {
          expect(ex.value.explanation.length >= 1 && ex.value.explanation.length <= 5000).toBe(true);
        }
      })
    );
  });
});
