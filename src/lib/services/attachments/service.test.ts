import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { contentDisposition, errorBody, statusFor } from "./http";
import { MAX_ATTACHMENT_BYTES } from "./rules";
import {
  createAttachmentService,
  type AttachmentRow,
  type AttachmentStore,
  type BlobStore,
  type PageAccess,
} from "./service";

const PAGE = "11111111-1111-4111-8111-111111111111";
const ID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ID_MISSING = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const text = (s: string) => new TextEncoder().encode(s);

interface Setup {
  level?: PageAccess;
  rows?: AttachmentRow[];
  failBlobUpload?: boolean;
  failBlobRemove?: boolean;
  failInsert?: boolean;
}

function setup(options: Setup = {}) {
  const rows = new Map<string, AttachmentRow>((options.rows ?? []).map((r) => [r.id, r]));
  const blobs = new Map<string, { bytes: Uint8Array; contentType: string }>();
  for (const r of rows.values()) blobs.set(r.storagePath, { bytes: text("stored"), contentType: r.contentType });
  const calls: string[] = [];

  const store: AttachmentStore = {
    async pageAccess() {
      calls.push("pageAccess");
      return { level: options.level ?? "owner", error: null };
    },
    async list() {
      calls.push("list");
      return { rows: [...rows.values()], error: null };
    },
    async get(_pageId, id) {
      calls.push("get");
      return { row: rows.get(id) ?? null, error: null };
    },
    async insert(row) {
      calls.push("insert");
      if (options.failInsert) return { row: null, error: { code: "XX000", message: "db" } };
      rows.set(row.id, row);
      return { row, error: null };
    },
    async delete(_pageId, id) {
      calls.push("delete");
      return { deleted: rows.delete(id), error: null };
    },
  };

  const blobStore: BlobStore = {
    async upload(path, bytes, contentType) {
      calls.push("blob.upload");
      if (options.failBlobUpload) return { error: { message: "storage down" } };
      blobs.set(path, { bytes, contentType });
      return { error: null };
    },
    async download(path) {
      calls.push("blob.download");
      const found = blobs.get(path);
      return found ? { bytes: found.bytes, error: null } : { bytes: null, error: { message: "gone" } };
    },
    async remove(path) {
      calls.push("blob.remove");
      if (options.failBlobRemove) return { error: { message: "storage down" } };
      blobs.delete(path);
      return { error: null };
    },
  };

  let n = 0;
  const service = createAttachmentService(store, blobStore, {
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  });
  return { service, rows, blobs, calls };
}

const existing = (overrides: Partial<AttachmentRow> = {}): AttachmentRow => ({
  id: ID_A,
  pageId: PAGE,
  filename: "notes.pdf",
  storagePath: `${PAGE}/${ID_A}-notes.pdf`,
  sizeBytes: 6,
  contentType: "application/pdf",
  createdAt: "2027-01-01T00:00:00Z",
  ...overrides,
});

describe("upload (R4.1-R4.4)", () => {
  it("stores the file, links it to the page and confirms it", async () => {
    const t = setup();
    const result = await t.service.upload(PAGE, {
      name: "My Notes (final).pdf",
      type: "application/pdf",
      bytes: text("%PDF-1.4 hello"),
    });
    expect(result).toMatchObject({
      ok: true,
      value: {
        filename: "My Notes (final).pdf",
        contentType: "application/pdf",
        sizeBytes: 14,
        isImage: false,
      },
    });
    const stored = [...t.rows.values()];
    expect(stored).toHaveLength(1);
    expect(stored[0].storagePath.startsWith(`${PAGE}/`)).toBe(true);
    expect(t.blobs.has(stored[0].storagePath)).toBe(true);
  });

  it("accepts exactly 25 MB and rejects 25 MB plus one byte, leaving attachments unchanged", async () => {
    const t = setup({ rows: [existing()] });
    const atLimit = await t.service.upload(PAGE, {
      name: "big.bin",
      type: "application/octet-stream",
      bytes: new Uint8Array(MAX_ATTACHMENT_BYTES),
    });
    expect(atLimit.ok).toBe(true);

    const before = [...t.rows.keys()].sort();
    const blobsBefore = [...t.blobs.keys()].sort();
    const over = await t.service.upload(PAGE, {
      name: "too-big.bin",
      type: "application/octet-stream",
      bytes: new Uint8Array(MAX_ATTACHMENT_BYTES + 1),
    });
    expect(over).toMatchObject({
      ok: false,
      error: { code: "validation", field: "size", message: expect.stringContaining("25 megabytes") },
    });
    expect([...t.rows.keys()].sort()).toEqual(before);
    expect([...t.blobs.keys()].sort()).toEqual(blobsBefore);
  });

  it("rejects an empty file with an 'empty files' message and stores nothing", async () => {
    const t = setup();
    const result = await t.service.upload(PAGE, {
      name: "empty.txt",
      type: "text/plain",
      bytes: new Uint8Array(0),
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "validation", field: "file", message: expect.stringContaining("Empty files") },
    });
    expect(t.rows.size).toBe(0);
    expect(t.calls).not.toContain("blob.upload");
  });

  it("recognizes real images by their bytes and displays them inline", async () => {
    const t = setup();
    const result = await t.service.upload(PAGE, {
      name: "diagram.png",
      type: "application/octet-stream",
      bytes: PNG,
    });
    expect(result).toMatchObject({ ok: true, value: { contentType: "image/png", isImage: true } });
  });

  it("does not treat a file as an image because of its name or claimed type", async () => {
    const t = setup();
    const fake = await t.service.upload(PAGE, {
      name: "photo.png",
      type: "image/png",
      bytes: text("<html><script>alert(1)</script></html>"),
    });
    const svg = await t.service.upload(PAGE, {
      name: "logo.svg",
      type: "image/svg+xml",
      bytes: text('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    });
    expect(fake).toMatchObject({
      ok: true,
      value: { isImage: false, contentType: "application/octet-stream" },
    });
    expect(svg).toMatchObject({ ok: true, value: { isImage: false } });
  });

  it("stores a safe storage key and a sanitized display name", async () => {
    const t = setup();
    const result = await t.service.upload(PAGE, {
      name: "..\\..\\etc/résumé final.pdf",
      type: "application/pdf",
      bytes: text("x"),
    });
    expect(result).toMatchObject({ ok: true, value: { filename: "résumé final.pdf" } });
    const [row] = [...t.rows.values()];
    expect(row.storagePath).toMatch(new RegExp(`^${PAGE}/[0-9a-f-]{36}-[A-Za-z0-9._-]+$`));
    expect(row.storagePath).not.toContain("..");
  });

  it("denies upload to a page the caller cannot write to, storing nothing", async () => {
    for (const level of ["none", "view"] as const) {
      const t = setup({ level });
      const result = await t.service.upload(PAGE, { name: "a.txt", type: "text/plain", bytes: text("x") });
      expect(result).toMatchObject({ ok: false, error: { code: "not_authorized" } });
      expect(t.rows.size).toBe(0);
      expect(t.blobs.size).toBe(0);
    }
  });

  it("removes the stored file if linking it to the page fails", async () => {
    const t = setup({ failInsert: true });
    const result = await t.service.upload(PAGE, { name: "a.txt", type: "text/plain", bytes: text("x") });
    expect(result).toMatchObject({ ok: false, error: { code: "service_unavailable" } });
    expect(t.blobs.size).toBe(0);
  });

  it("reports a storage failure without creating an attachment", async () => {
    const t = setup({ failBlobUpload: true });
    const result = await t.service.upload(PAGE, { name: "a.txt", type: "text/plain", bytes: text("x") });
    expect(result).toMatchObject({ ok: false, error: { code: "service_unavailable" } });
    expect(t.rows.size).toBe(0);
  });
});

describe("download (R4.5)", () => {
  it("returns the original file name, type and unchanged bytes", async () => {
    const t = setup();
    const bytes = Uint8Array.from([0, 1, 2, 250, 255, 7]);
    const uploaded = await t.service.upload(PAGE, {
      name: "data.bin",
      type: "application/octet-stream",
      bytes,
    });
    if (!uploaded.ok) throw new Error("setup");
    const result = await t.service.download(PAGE, uploaded.value.id);
    expect(result).toMatchObject({ ok: true, value: { filename: "data.bin" } });
    if (result.ok) expect([...result.value.bytes]).toEqual([...bytes]);
  });
});

describe("delete (R4.7)", () => {
  it("removes the attachment and its stored file", async () => {
    const t = setup({ rows: [existing()] });
    expect(await t.service.remove(PAGE, ID_A)).toEqual({ ok: true, value: null });
    expect(t.rows.size).toBe(0);
    expect(t.blobs.size).toBe(0);
  });

  it("keeps the attachment if its file cannot be removed, so the student can retry", async () => {
    const t = setup({ rows: [existing()], failBlobRemove: true });
    expect(await t.service.remove(PAGE, ID_A)).toMatchObject({
      ok: false,
      error: { code: "service_unavailable" },
    });
    expect(t.rows.size).toBe(1);
  });

  it("denies a view-only caller", async () => {
    const t = setup({ rows: [existing()], level: "view" });
    expect(await t.service.remove(PAGE, ID_A)).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
    expect(t.rows.size).toBe(1);
  });
});

// Feature: student-digital-notebook, Property 13: Attachment authorization precedes existence
// Validates: Requirements 4.8
describe("Property 13: Attachment authorization precedes existence", () => {
  it("returns not-authorized to callers without access whether or not the attachment exists, and not-found only to authorized callers", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<PageAccess>("none", "view", "edit", "owner"),
        fc.boolean(),
        fc.constantFrom("download", "remove"),
        fc.constantFrom(ID_A, ID_MISSING, "not-a-uuid"),
        async (level, attachmentExists, operation, requestedId) => {
          const t = setup({ level, rows: attachmentExists ? [existing()] : [] });
          const result =
            operation === "download"
              ? await t.service.download(PAGE, requestedId)
              : await t.service.remove(PAGE, requestedId);

          const mayRead = level !== "none";
          const mayWrite = level === "edit" || level === "owner";
          const authorized = operation === "download" ? mayRead : mayWrite;

          if (!authorized) {
            // The same answer regardless of whether the attachment exists.
            expect(result).toMatchObject({ ok: false, error: { code: "not_authorized" } });
            // And the attachment was never even looked up.
            expect(t.calls).not.toContain("get");
          } else if (requestedId !== ID_A || !attachmentExists) {
            expect(result).toMatchObject({ ok: false, error: { code: "not_found" } });
          } else {
            expect(result.ok).toBe(true);
          }
        }
      )
    );
  });

  it("gives identical errors for an existing and a missing attachment to a caller with no access", async () => {
    const present = setup({ level: "none", rows: [existing()] });
    const absent = setup({ level: "none" });
    for (const op of ["download", "remove"] as const) {
      const a = await present.service[op](PAGE, ID_A);
      const b = await absent.service[op](PAGE, ID_A);
      expect(a).toEqual(b);
    }
  });

  it("applies the same rule to listing and to a malformed page id", async () => {
    expect(await setup({ level: "none" }).service.list(PAGE)).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
    expect(await setup().service.download("nope", ID_A)).toMatchObject({
      ok: false,
      error: { code: "not_authorized" },
    });
  });
});

describe("list", () => {
  it("returns the page's attachments with the inline-image flag", async () => {
    const t = setup({
      rows: [existing(), existing({ id: ID_MISSING, filename: "p.png", contentType: "image/png" })],
    });
    const result = await t.service.list(PAGE);
    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(result.value.map((a) => a.isImage)).toEqual([false, true]);
  });

  it("returns an empty list for a page without attachments", async () => {
    expect(await setup().service.list(PAGE)).toEqual({ ok: true, value: [] });
  });
});

describe("HTTP helpers", () => {
  it("maps error codes to status codes, using 413 for oversize files", () => {
    expect(statusFor({ code: "not_authorized", message: "" })).toBe(403);
    expect(statusFor({ code: "not_found", message: "" })).toBe(404);
    expect(statusFor({ code: "validation", message: "", field: "file" })).toBe(400);
    expect(statusFor({ code: "validation", message: "", field: "size" })).toBe(413);
    expect(statusFor({ code: "service_unavailable", message: "" })).toBe(503);
    expect(errorBody({ code: "not_found", message: "x", field: "attachment" })).toEqual({
      error: { code: "not_found", message: "x" },
    });
  });

  it("preserves the original file name in Content-Disposition", () => {
    expect(contentDisposition("attachment", "report.pdf")).toBe(
      `attachment; filename="report.pdf"; filename*=UTF-8''report.pdf`
    );
    const header = contentDisposition("inline", 'résumé "final" (1).pdf');
    expect(header).toContain(`filename*=UTF-8''r%C3%A9sum%C3%A9%20%22final%22%20%281%29.pdf`);
    expect(header).toContain('filename="r_sum_ _final_ (1).pdf"');
    // The quoted fallback cannot break out of its quotes.
    expect(header.split('filename="')[1].split('";')[0]).not.toContain('"');
  });
});
