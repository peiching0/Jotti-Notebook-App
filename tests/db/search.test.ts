import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import fc from "fast-check";
import { createTestDb, type TestDb } from "./harness";
import { searchCorpus, type CorpusItem } from "@/lib/services/search/match";
import type { SearchHit, SearchResultType } from "@/lib/services/search/types";

/**
 * Runs the real `public.search_content` function (migration 20261127000008)
 * in PGlite, as signed-in students, under Row Level Security.
 */

let t: TestDb;
let alice: string;
let bob: string;
let carol: string;
let counter = 0;

interface Row {
  item_type: string;
  item_id: string;
  title: string;
}

// --- document helpers ------------------------------------------------------

type Json = Record<string, unknown>;

const text = (value: string, marks?: Json[]): Json => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});
const para = (...content: Json[]): Json => ({ type: "paragraph", content });
const doc = (...blocks: Json[]): Json => ({ type: "doc", content: blocks });

// --- seed helpers ----------------------------------------------------------

async function cleanup(): Promise<void> {
  await t.db.exec(
    "delete from shares; delete from pages; delete from tasks; delete from events; " +
      "delete from sections; delete from notebooks;"
  );
}

interface PageSeed {
  title: string;
  description?: string;
  doc?: Json;
}

/** Create notebook > section > page as `owner`; returns the page id. */
async function addPage(owner: string, page: PageSeed): Promise<string> {
  const n = ++counter;
  return t.asUser(owner, async (q) => {
    const [nb] = await q.query<{ id: string }>(
      "insert into notebooks (name) values ($1) returning id",
      [`Notebook ${n}`]
    );
    const [sec] = await q.query<{ id: string }>(
      "insert into sections (notebook_id, name) values ($1, $2) returning id",
      [nb.id, `Section ${n}`]
    );
    const [row] = await q.query<{ id: string }>(
      `insert into pages (section_id, title, description, content_doc)
       values ($1, $2, $3, coalesce($4::jsonb, '{"type":"doc","content":[]}'::jsonb))
       returning id`,
      [
        sec.id,
        page.title,
        page.description ?? "",
        page.doc ? JSON.stringify(page.doc) : null,
      ]
    );
    return row.id;
  });
}

async function addTask(owner: string, title: string): Promise<string> {
  return t.asUser(owner, async (q) => {
    const [row] = await q.query<{ id: string }>(
      "insert into tasks (title) values ($1) returning id",
      [title]
    );
    return row.id;
  });
}

async function addEvent(owner: string, title: string): Promise<string> {
  return t.asUser(owner, async (q) => {
    const [row] = await q.query<{ id: string }>(
      "insert into events (title, start_time, end_time) values ($1, now(), now()) returning id",
      [title]
    );
    return row.id;
  });
}

/** Run the search function as `user`. */
async function search(user: string, query: string | null): Promise<Row[]> {
  return t.asUser(user, (q) =>
    q.query<Row>("select item_type, item_id, title from public.search_content($1)", [query])
  );
}

const titles = (rows: Row[]): string[] => rows.map((r) => r.title);

beforeAll(async () => {
  t = await createTestDb();
  alice = await t.createUser("alice@example.com");
  bob = await t.createUser("bob@example.com");
  carol = await t.createUser("carol@example.com");
}, 60_000);

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await cleanup();
});

describe("search_content: matching", () => {
  it("matches page titles, descriptions and content text, ignoring case", async () => {
    const byTitle = await addPage(alice, { title: "Photosynthesis" });
    const byDescription = await addPage(alice, {
      title: "Biology overview",
      description: "Notes on PHOTOSYNTHESIS",
    });
    const byContent = await addPage(alice, {
      title: "Plants",
      doc: doc(para(text("How plants make food by photoSYNTHesis."))),
    });
    await addPage(alice, { title: "Chemistry", doc: doc(para(text("Atoms."))) });

    const rows = await search(alice, "photosynthesis");
    expect(rows.map((r) => r.item_id).sort()).toEqual([byTitle, byDescription, byContent].sort());
    expect(rows.every((r) => r.item_type === "page")).toBe(true);

    expect(await search(alice, "PHOTOSYNTHESIS")).toHaveLength(3);
  });

  it("finds text nested in lists and formatted with marks", async () => {
    const nested = doc(
      { type: "heading", attrs: { level: 2 }, content: [text("Week 3")] },
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [para(text("first point"))] },
          {
            type: "listItem",
            content: [
              para(
                text("second "),
                text("Krebs Cycle", [{ type: "bold" }, { type: "italic" }]),
                text(" details")
              ),
              {
                type: "orderedList",
                content: [{ type: "listItem", content: [para(text("deeply NESTED idea"))] }],
              },
            ],
          },
        ],
      }
    );
    const id = await addPage(alice, { title: "Lecture", doc: nested });

    for (const query of ["krebs cycle", "FIRST POINT", "deeply nested", "week 3"]) {
      const rows = await search(alice, query);
      expect(rows.map((r) => r.item_id)).toEqual([id]);
    }
  });

  it("searches text only, not node names, mark names or attributes", async () => {
    await addPage(alice, {
      title: "Links",
      doc: doc(
        para(
          text("visit", [
            { type: "link", attrs: { href: "https://example.com/secretpath" } },
            { type: "bold" },
          ])
        )
      ),
    });
    for (const query of ["paragraph", "bold", "secretpath", "listItem", "doc"]) {
      expect(await search(alice, query)).toEqual([]);
    }
    expect(await search(alice, "visit")).toHaveLength(1);
  });

  it("matches task titles and event titles", async () => {
    const taskId = await addTask(alice, "Finish Chemistry Lab report");
    const eventId = await addEvent(alice, "chemistry midterm");
    await addTask(alice, "Buy milk");

    const rows = await search(alice, "CHEMISTRY");
    expect(rows).toEqual([
      { item_type: "task", item_id: taskId, title: "Finish Chemistry Lab report" },
      { item_type: "event", item_id: eventId, title: "chemistry midterm" },
    ]);
  });

  it("returns an empty set when nothing matches", async () => {
    await addPage(alice, { title: "Biology" });
    await addTask(alice, "Read");
    expect(await search(alice, "quantum")).toEqual([]);
  });

  it("matches non-ASCII text typed in the same case", async () => {
    const id = await addPage(alice, { title: "Café notes" });
    const rows = await search(alice, "café");
    expect(rows.map((r) => r.item_id)).toEqual([id]);
  });

  it("trims the query before matching", async () => {
    const id = await addTask(alice, "Essay draft");
    const rows = await search(alice, "\t  essay DRAFT \n");
    expect(rows.map((r) => r.item_id)).toEqual([id]);
  });

  it("each result carries its content type and title", async () => {
    await addPage(alice, { title: "Alpha page" });
    await addTask(alice, "Alpha task");
    await addEvent(alice, "Alpha event");
    const rows = await search(alice, "alpha");
    expect(rows.map((r) => [r.item_type, r.title])).toEqual([
      ["page", "Alpha page"],
      ["task", "Alpha task"],
      ["event", "Alpha event"],
    ]);
    for (const row of rows) expect(row.item_id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("search_content: ownership", () => {
  it("never returns another student's matching content", async () => {
    await addPage(bob, { title: "Shared topic", doc: doc(para(text("topic text"))) });
    await addTask(bob, "topic task");
    await addEvent(bob, "topic event");
    const mine = await addTask(alice, "my topic task");

    const rows = await search(alice, "topic");
    expect(rows.map((r) => r.item_id)).toEqual([mine]);
    expect(await search(carol, "topic")).toEqual([]);
  });

  it("excludes pages shared with the caller (owned content only)", async () => {
    const sharedPage = await addPage(bob, { title: "Shared with alice" });
    const sharedViaNotebook = await addPage(bob, { title: "Notebook share page" });
    await t.asUser(bob, (q) =>
      q.query(
        "insert into shares (item_type, item_id, recipient_id, access_level) values ('page', $1, $2, 'view')",
        [sharedPage, alice]
      )
    );
    const [{ notebook_id }] = await t.admin.query<{ notebook_id: string }>(
      `select s.notebook_id from pages p join sections s on s.id = p.section_id where p.id = $1`,
      [sharedViaNotebook]
    );
    await t.asUser(bob, (q) =>
      q.query(
        "insert into shares (item_type, item_id, recipient_id, access_level) values ('notebook', $1, $2, 'edit')",
        [notebook_id, alice]
      )
    );
    const own = await addPage(alice, { title: "Alice own shared-looking page" });

    // Sanity check: Row Level Security does let alice read both shared pages.
    const visible = await t.asUser(alice, (q) =>
      q.query<{ id: string }>("select id from pages where id in ($1, $2)", [
        sharedPage,
        sharedViaNotebook,
      ])
    );
    expect(visible).toHaveLength(2);

    const rows = await search(alice, "shared");
    expect(rows.map((r) => r.item_id)).toEqual([own]);
    expect(titles(await search(bob, "shared"))).toEqual(["Shared with alice"]);
  });

  it("is not callable by the anon role", async () => {
    await expect(
      t.asAnon((q) => q.query("select * from public.search_content('a')"))
    ).rejects.toThrow();
  });
});

describe("search_content: the query is a plain substring", () => {
  it("treats %, _ and \\ literally", async () => {
    const percent = await addPage(alice, { title: "100% done" });
    const underscore = await addTask(alice, "plan a_b");
    await addTask(alice, "plan axb");
    const backslash = await addEvent(alice, "dir back\\slash");
    await addPage(alice, { title: "plain" });

    expect((await search(alice, "%")).map((r) => r.item_id)).toEqual([percent]);
    expect((await search(alice, "_")).map((r) => r.item_id)).toEqual([underscore]);
    expect((await search(alice, "a_b")).map((r) => r.item_id)).toEqual([underscore]);
    expect((await search(alice, "\\")).map((r) => r.item_id)).toEqual([backslash]);
    expect(await search(alice, "%%")).toEqual([]);
    expect(await search(alice, "a%b")).toEqual([]);
    expect(await search(alice, "\\%")).toEqual([]);
  });

  it("treats wildcard characters in page content literally", async () => {
    const id = await addPage(alice, {
      title: "Maths",
      doc: doc(para(text("grade: 95% (top_10) \\o/"))),
    });
    await addPage(alice, { title: "Other", doc: doc(para(text("grade 95 top 10"))) });
    expect((await search(alice, "95%")).map((r) => r.item_id)).toEqual([id]);
    expect((await search(alice, "top_10")).map((r) => r.item_id)).toEqual([id]);
    expect((await search(alice, "\\o/")).map((r) => r.item_id)).toEqual([id]);
    expect(await search(alice, "top%10")).toEqual([]);
  });
});

describe("search_content: query length", () => {
  it("returns no rows for an empty, whitespace-only or missing query", async () => {
    await addPage(alice, { title: "Has space in it" });
    await addTask(alice, "task");
    for (const query of ["", " ", "   ", "\t\n", " \r\n\t "]) {
      expect(await search(alice, query)).toEqual([]);
    }
    expect(await search(alice, null)).toEqual([]);
  });

  it("accepts 200 characters and returns no rows for 201", async () => {
    const long = "a".repeat(200);
    const id = await addTask(alice, long);
    expect((await search(alice, long)).map((r) => r.item_id)).toEqual([id]);
    expect((await search(alice, `  ${long}  `)).map((r) => r.item_id)).toEqual([id]);
    expect(await search(alice, "a".repeat(201))).toEqual([]);
    expect((await search(alice, "a")).map((r) => r.item_id)).toEqual([id]);
  });
});

describe("search_content: ordering and cap", () => {
  it("orders pages, tasks, events, then by lower-cased title, then by id", async () => {
    await addEvent(alice, "z match event");
    await addTask(alice, "Banana match");
    await addPage(alice, { title: "Cherry match" });
    await addEvent(alice, "A match event");
    await addPage(alice, { title: "apple match" });
    await addTask(alice, "apple match");
    await addPage(alice, { title: "Banana MATCH" });

    const rows = await search(alice, "match");
    expect(rows.map((r) => `${r.item_type}:${r.title}`)).toEqual([
      "page:apple match",
      "page:Banana MATCH",
      "page:Cherry match",
      "task:apple match",
      "task:Banana match",
      "event:A match event",
      "event:z match event",
    ]);
  });

  it("breaks title ties by id", async () => {
    const ids = [
      await addTask(alice, "same title"),
      await addTask(alice, "Same Title"),
      await addTask(alice, "SAME TITLE"),
    ];
    const rows = await search(alice, "same title");
    expect(rows.map((r) => r.item_id)).toEqual([...ids].sort());
  });

  it("returns at most 200 rows, keeping the first 200 in order", async () => {
    await t.admin.query(
      "insert into tasks (owner_id, title) select $1, 'capped ' || lpad(g::text, 3, '0') from generate_series(1, 250) g",
      [alice]
    );
    const rows = await search(alice, "capped");
    expect(rows).toHaveLength(200);
    expect(rows[0].title).toBe("capped 001");
    expect(rows[199].title).toBe("capped 200");
  });
});

// Feature: student-digital-notebook, Property 11: Search case-insensitive substring over owned content
// Validates: Requirements 8.1, 8.2, 8.3, 8.5
describe("Property 11: search over owned content", () => {
  const TOKENS = [
    "Cell",
    "cell",
    "CELL",
    "mitosis",
    "Mito",
    "ab",
    "AB",
    "x",
    "X",
    "100%",
    "a_b",
    "%",
    "_",
    "\\",
    "go",
  ];

  const textArb = fc
    .tuple(
      fc.array(fc.constantFrom(...TOKENS), { minLength: 1, maxLength: 4 }),
      fc.constantFrom("", " ")
    )
    .map(([tokens, separator]) => tokens.join(separator));

  interface GenItem {
    type: SearchResultType;
    mine: boolean;
    title: string;
    description: string;
    segments: string[];
  }

  const itemArb: fc.Arbitrary<GenItem> = fc.record({
    type: fc.constantFrom<SearchResultType>("page", "task", "event"),
    mine: fc.boolean(),
    title: textArb,
    description: fc.oneof(fc.constant(""), textArb),
    segments: fc.array(textArb, { maxLength: 3 }),
  });

  const padArb = fc.constantFrom("", " ", "\t", "  ");
  const rawQueryArb = fc.oneof(
    fc.tuple(padArb, textArb, padArb).map(([a, q, b]) => `${a}${q}${b}`),
    fc.constantFrom("", " ", "\t\n")
  );

  type CaseMode = "same" | "lower" | "upper" | "mixed";

  function applyCase(value: string, mode: CaseMode): string {
    switch (mode) {
      case "lower":
        return value.toLowerCase();
      case "upper":
        return value.toUpperCase();
      case "mixed":
        return [...value]
          .map((c, i) => (i % 2 === 0 ? c.toUpperCase() : c.toLowerCase()))
          .join("");
      default:
        return value;
    }
  }

  /** A page's content: each segment in a different kind of block, with marks. */
  function docFromSegments(segments: readonly string[]): Json {
    return doc(
      ...segments.map((segment, i): Json => {
        switch (i % 3) {
          case 0:
            return para(text(segment));
          case 1:
            return {
              type: "bulletList",
              content: [{ type: "listItem", content: [para(text(segment, [{ type: "bold" }]))] }],
            };
          default:
            return {
              type: "heading",
              attrs: { level: 2 },
              content: [
                text(segment, [{ type: "italic" }, { type: "link", attrs: { href: "https://x.test" } }]),
              ],
            };
        }
      })
    );
  }

  async function seed(owner: string, item: GenItem): Promise<string> {
    if (item.type === "page") {
      return addPage(owner, {
        title: item.title,
        description: item.description,
        doc: docFromSegments(item.segments),
      });
    }
    return item.type === "task" ? addTask(owner, item.title) : addEvent(owner, item.title);
  }

  const keyOf = (hit: SearchHit): string => `${hit.type}:${hit.id}:${hit.title}`;

  it(
    "returns exactly the owned items whose title or text contains the query, in order",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(itemArb, { maxLength: 8 }),
          rawQueryArb,
          fc.boolean(),
          fc.nat(),
          fc.nat(),
          fc.nat(),
          fc.constantFrom<CaseMode>("same", "lower", "upper", "mixed"),
          async (items, rawQuery, useSlice, pick, from, to, mode) => {
            await cleanup();

            const corpus: CorpusItem[] = [];
            const fields: string[] = [];
            for (const item of items) {
              const owner = item.mine ? alice : bob;
              const id = await seed(owner, item);
              const isPage = item.type === "page";
              corpus.push({
                type: item.type,
                id,
                ownerId: owner,
                title: item.title,
                text: isPage ? [item.description, item.segments.join(" ")] : [],
              });
              fields.push(item.title);
              if (isPage) fields.push(item.description, item.segments.join(" "));
            }

            let query = rawQuery;
            if (useSlice && fields.length > 0) {
              const field = fields[pick % fields.length];
              if (field.length > 0) {
                const start = from % field.length;
                const end = start + 1 + (to % (field.length - start));
                query = applyCase(field.slice(start, end), mode);
              }
            }

            const expected = searchCorpus(corpus, alice, query);
            const actual: SearchHit[] = (await search(alice, query)).map((r) => ({
              type: r.item_type as SearchResultType,
              id: r.item_id,
              title: r.title,
            }));

            // Same set of {type, id, title} ...
            expect(actual.map(keyOf).sort()).toEqual(expected.map(keyOf).sort());
            // ... in the same order.
            expect(actual).toEqual(expected);
          }
        ),
        { numRuns: 25 }
      );
    },
    240_000
  );
});
