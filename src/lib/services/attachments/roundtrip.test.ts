/**
 * Integration test: attachment store-and-retrieve round trip through Storage.
 *
 * Requirements: 4.1, 4.5, 4.7 (plus 4.3 / 4.4 size rejection and 4.6 / 4.8
 * authorization-before-existence, which the round trip depends on).
 *
 * IMPORTANT: these tests run against an IN-MEMORY FAKE of Supabase Storage (a
 * path -> bytes/content-type map) and of the `attachments` metadata table
 * behind the service's `BlobStore` / `AttachmentStore` ports. They do not talk
 * to a live Supabase project. The real `createAttachmentService` and the real
 * download/delete route handlers (`.../attachments/[attachmentId]/route.ts`,
 * with `getAttachmentService` replaced by a service wired to the fakes) are
 * exercised.
 *
 * Still needing a live Supabase project (not asserted here):
 *   - that the real Storage bucket accepts and returns the bytes unchanged
 *     (no re-encoding, correct object metadata);
 *   - Row Level Security on storage.objects and the attachments table, i.e.
 *     that a non-owner is refused by the database even if the service check
 *     were bypassed (the fake only models the service-level page access check);
 *   - the 25 MB bucket file_size_limit configured in the migration;
 *   - real "within 5 seconds" download latency (R4.5). Here only the service's
 *     own overhead is bounded.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const hooks = vi.hoisted(() => ({ service: null as unknown }));

vi.mock("@/lib/services/attachments", () => ({
  getAttachmentService: () => hooks.service,
}));

import {
  GET,
  DELETE,
} from "@/app/api/pages/[pageId]/attachments/[attachmentId]/route";
import { MAX_ATTACHMENT_BYTES } from "./rules";
import {
  createAttachmentService,
  type AttachmentRow,
  type AttachmentStore,
  type BlobStore,
  type PageAccess,
} from "./service";

const PAGE = "11111111-1111-4111-8111-111111111111";
const OTHER_PAGE = "22222222-2222-4222-8222-222222222222";

const PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Deterministic non-trivial bytes, including 0x00 and 0xFF. */
function bytesOf(length: number, seed = 7): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed;
  for (let i = 0; i < length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out[i] = x & 0xff;
  }
  return out;
}

function pngBytes(): Uint8Array {
  const out = bytesOf(2048);
  out.set(PNG_HEADER, 0);
  return out;
}

// ---------------------------------------------------------------------------
// In-memory fake Storage + metadata table
// ---------------------------------------------------------------------------
function makeWorld(access: Partial<Record<string, PageAccess>> = { [PAGE]: "owner" }) {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const rows = new Map<string, AttachmentRow>();

  const store: AttachmentStore = {
    async pageAccess(pageId) {
      return { level: access[pageId] ?? "none", error: null };
    },
    async list(pageId) {
      return {
        rows: [...rows.values()].filter((r) => r.pageId === pageId),
        error: null,
      };
    },
    async get(pageId, id) {
      const row = rows.get(id);
      return { row: row && row.pageId === pageId ? row : null, error: null };
    },
    async insert(row) {
      rows.set(row.id, row);
      return { row, error: null };
    },
    async delete(pageId, id) {
      const row = rows.get(id);
      if (!row || row.pageId !== pageId) return { deleted: false, error: null };
      rows.delete(id);
      return { deleted: true, error: null };
    },
  };

  const blobs: BlobStore = {
    async upload(path, bytes, contentType) {
      // Storage keeps its own copy, as a real bucket would.
      objects.set(path, { bytes: bytes.slice(), contentType });
      return { error: null };
    },
    async download(path) {
      const found = objects.get(path);
      if (!found) return { bytes: null, error: { message: "Object not found" } };
      return { bytes: found.bytes.slice(), error: null };
    },
    async remove(path) {
      objects.delete(path); // already gone counts as success
      return { error: null };
    },
  };

  let n = 0;
  const service = createAttachmentService(store, blobs, {
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  });
  hooks.service = service;
  return { service, objects, rows, store, blobs };
}

const urlFor = (pageId: string, id: string, query = "") =>
  `http://localhost:3000/api/pages/${pageId}/attachments/${id}${query}`;

beforeEach(() => {
  hooks.service = null;
});

// ---------------------------------------------------------------------------
describe("attachment store-and-retrieve round trip", () => {
  it("R4.1/R4.5: uploaded bytes come back identical with the same content type and filename", async () => {
    const w = makeWorld();
    const content = bytesOf(10_000);

    const up = await w.service.upload(PAGE, {
      name: "lecture notes.pdf",
      type: "application/pdf",
      bytes: content,
    });
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    expect(up.value.filename).toBe("lecture notes.pdf");
    expect(up.value.contentType).toBe("application/pdf");
    expect(up.value.sizeBytes).toBe(content.length);
    expect(up.value.isImage).toBe(false);

    const started = performance.now();
    const down = await w.service.download(PAGE, up.value.id);
    expect(performance.now() - started).toBeLessThan(5000);

    expect(down.ok).toBe(true);
    if (!down.ok) return;
    expect(down.value.filename).toBe("lecture notes.pdf");
    expect(down.value.contentType).toBe("application/pdf");
    expect(Array.from(down.value.bytes)).toEqual(Array.from(content));
  });

  it("R4.1: the file lands in Storage and a metadata row links it to the page", async () => {
    const w = makeWorld();
    const up = await w.service.upload(PAGE, {
      name: "a.txt",
      type: "text/plain",
      bytes: new TextEncoder().encode("hello"),
    });
    expect(up.ok).toBe(true);
    if (!up.ok) return;

    expect(w.rows.size).toBe(1);
    const row = w.rows.get(up.value.id)!;
    expect(row.pageId).toBe(PAGE);
    expect(row.sizeBytes).toBe(5);
    expect(row.storagePath.startsWith(`${PAGE}/`)).toBe(true);
    expect(w.objects.has(row.storagePath)).toBe(true);
    expect(w.objects.size).toBe(1);
  });

  it("R4.1: list returns the page's attachments only", async () => {
    const w = makeWorld({ [PAGE]: "owner", [OTHER_PAGE]: "owner" });
    const a = await w.service.upload(PAGE, { name: "a.bin", type: "", bytes: bytesOf(10) });
    const b = await w.service.upload(PAGE, { name: "b.bin", type: "", bytes: bytesOf(20) });
    const c = await w.service.upload(OTHER_PAGE, { name: "c.bin", type: "", bytes: bytesOf(30) });
    expect([a, b, c].every((r) => r.ok)).toBe(true);

    const listed = await w.service.list(PAGE);

    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.value.map((x) => x.filename).sort()).toEqual(["a.bin", "b.bin"]);
  });

  it("R4.2: a real PNG round-trips as an inline-able image with identical bytes", async () => {
    const w = makeWorld();
    const png = pngBytes();

    const up = await w.service.upload(PAGE, { name: "pic.png", type: "image/png", bytes: png });
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    expect(up.value.isImage).toBe(true);
    expect(up.value.contentType).toBe("image/png");

    const down = await w.service.download(PAGE, up.value.id);
    expect(down.ok).toBe(true);
    if (!down.ok) return;
    expect(down.value.isImage).toBe(true);
    expect(Array.from(down.value.bytes)).toEqual(Array.from(png));
  });

  it("R4.5: a file claiming to be an image but not matching its bytes is not stored as an image", async () => {
    const w = makeWorld();
    const up = await w.service.upload(PAGE, {
      name: "evil.png",
      type: "image/png",
      bytes: new TextEncoder().encode("<svg onload=alert(1)>"),
    });

    expect(up.ok).toBe(true);
    if (!up.ok) return;
    expect(up.value.isImage).toBe(false);
    expect(up.value.contentType).toBe("application/octet-stream");
  });

  it("R4.1: a file of exactly 25 MB is accepted and round-trips", async () => {
    const w = makeWorld();
    const big = bytesOf(MAX_ATTACHMENT_BYTES);

    const up = await w.service.upload(PAGE, { name: "big.bin", type: "application/zip", bytes: big });
    expect(up.ok).toBe(true);
    if (!up.ok) return;

    const down = await w.service.download(PAGE, up.value.id);
    expect(down.ok).toBe(true);
    if (!down.ok) return;
    expect(down.value.bytes.length).toBe(MAX_ATTACHMENT_BYTES);
    expect(Buffer.compare(Buffer.from(down.value.bytes), Buffer.from(big))).toBe(0);
  });
});

// ---------------------------------------------------------------------------
describe("rejected uploads change nothing", () => {
  it("R4.3: a file over 25 MB is rejected with the size limit message and nothing is stored", async () => {
    const w = makeWorld();
    const existing = await w.service.upload(PAGE, {
      name: "keep.txt",
      type: "text/plain",
      bytes: bytesOf(10),
    });
    expect(existing.ok).toBe(true);

    const up = await w.service.upload(PAGE, {
      name: "huge.bin",
      type: "application/octet-stream",
      bytes: new Uint8Array(MAX_ATTACHMENT_BYTES + 1),
    });

    expect(up.ok).toBe(false);
    if (up.ok) return;
    expect(up.error.code).toBe("validation");
    expect(up.error.field).toBe("size");
    expect(up.error.message).toMatch(/25 megabytes/);
    expect(w.objects.size).toBe(1);
    expect(w.rows.size).toBe(1);
    const listed = await w.service.list(PAGE);
    expect(listed.ok && listed.value.map((x) => x.filename)).toEqual(["keep.txt"]);
  });

  it("R4.4: a 0-byte file is rejected as empty and nothing is stored", async () => {
    const w = makeWorld();

    const up = await w.service.upload(PAGE, {
      name: "empty.txt",
      type: "text/plain",
      bytes: new Uint8Array(0),
    });

    expect(up.ok).toBe(false);
    if (up.ok) return;
    expect(up.error.code).toBe("validation");
    expect(up.error.message).toMatch(/empty files are not accepted/i);
    expect(w.objects.size).toBe(0);
    expect(w.rows.size).toBe(0);
  });

  it("R4.6: a caller without access cannot upload, and nothing is stored", async () => {
    const w = makeWorld({ [PAGE]: "none" });

    const up = await w.service.upload(PAGE, { name: "a.txt", type: "", bytes: bytesOf(5) });

    expect(up.ok).toBe(false);
    if (up.ok) return;
    expect(up.error.code).toBe("not_authorized");
    expect(w.objects.size).toBe(0);
    expect(w.rows.size).toBe(0);
  });

  it("a failed metadata insert leaves no orphaned object in Storage", async () => {
    const w = makeWorld();
    const failing: AttachmentStore = {
      ...w.store,
      async insert() {
        return { row: null, error: { code: "XX000", message: "db down" } };
      },
    };
    const service = createAttachmentService(failing, w.blobs);

    const up = await service.upload(PAGE, { name: "a.txt", type: "", bytes: bytesOf(5) });

    expect(up.ok).toBe(false);
    expect(w.objects.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
describe("delete removes both the object and the row", () => {
  it("R4.7: deleting removes the stored file and the metadata row, and a later download is not found", async () => {
    const w = makeWorld();
    const up = await w.service.upload(PAGE, { name: "a.txt", type: "text/plain", bytes: bytesOf(50) });
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    const path = w.rows.get(up.value.id)!.storagePath;
    expect(w.objects.has(path)).toBe(true);

    const del = await w.service.remove(PAGE, up.value.id);

    expect(del.ok).toBe(true);
    expect(w.objects.has(path)).toBe(false);
    expect(w.objects.size).toBe(0);
    expect(w.rows.has(up.value.id)).toBe(false);

    const down = await w.service.download(PAGE, up.value.id);
    expect(down.ok).toBe(false);
    if (down.ok) return;
    expect(down.error.code).toBe("not_found");

    const listed = await w.service.list(PAGE);
    expect(listed.ok && listed.value).toEqual([]);
  });

  it("R4.7: deleting one attachment leaves the others intact", async () => {
    const w = makeWorld();
    const a = await w.service.upload(PAGE, { name: "a.bin", type: "", bytes: bytesOf(10, 1) });
    const b = await w.service.upload(PAGE, { name: "b.bin", type: "", bytes: bytesOf(10, 2) });
    if (!a.ok || !b.ok) throw new Error("setup failed");

    await w.service.remove(PAGE, a.value.id);

    const down = await w.service.download(PAGE, b.value.id);
    expect(down.ok).toBe(true);
    expect(w.objects.size).toBe(1);
    expect(w.rows.size).toBe(1);
  });

  it("R4.8: deleting an attachment that does not exist is 'not found' for an owner", async () => {
    const w = makeWorld();
    const del = await w.service.remove(PAGE, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");

    expect(del.ok).toBe(false);
    if (del.ok) return;
    expect(del.error.code).toBe("not_found");
  });

  it("R4.6/R4.8: a caller without access gets 'not authorized' for download and delete, and the file survives", async () => {
    const owner = makeWorld({ [PAGE]: "owner" });
    const up = await owner.service.upload(PAGE, { name: "a.txt", type: "", bytes: bytesOf(10) });
    if (!up.ok) throw new Error("setup failed");

    // Same storage and table, different caller with no access to the page.
    const intruder = createAttachmentService(
      { ...owner.store, async pageAccess() { return { level: "none" as const, error: null }; } },
      owner.blobs
    );

    for (const op of [
      () => intruder.download(PAGE, up.value.id),
      () => intruder.remove(PAGE, up.value.id),
      // Authorization is checked before existence.
      () => intruder.download(PAGE, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
      () => intruder.remove(PAGE, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
    ]) {
      const r = await op();
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.error.code).toBe("not_authorized");
    }
    expect(owner.objects.size).toBe(1);
    expect(owner.rows.size).toBe(1);
  });
});

// ---------------------------------------------------------------------------
describe("download and delete route handlers over the same fakes", () => {
  it("R4.5: GET returns the identical bytes, content type and original filename", async () => {
    const w = makeWorld();
    const content = bytesOf(4096, 99);
    const up = await w.service.upload(PAGE, {
      name: "résumé draft.pdf",
      type: "application/pdf",
      bytes: content,
    });
    if (!up.ok) throw new Error("setup failed");

    const res = await GET(new Request(urlFor(PAGE, up.value.id)), {
      params: { pageId: PAGE, attachmentId: up.value.id },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Content-Length")).toBe(String(content.length));
    const disposition = res.headers.get("Content-Disposition")!;
    expect(disposition.startsWith("attachment;")).toBe(true);
    expect(disposition).toContain(`filename*=UTF-8''${encodeURIComponent("résumé draft.pdf")}`);
    const body = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(body)).toEqual(Array.from(content));
  });

  it("R4.2: GET with ?inline=1 serves a real image inline, but never a non-image", async () => {
    const w = makeWorld();
    const img = await w.service.upload(PAGE, { name: "p.png", type: "image/png", bytes: pngBytes() });
    const doc = await w.service.upload(PAGE, { name: "d.html", type: "text/html", bytes: bytesOf(30) });
    if (!img.ok || !doc.ok) throw new Error("setup failed");

    const imgRes = await GET(new Request(urlFor(PAGE, img.value.id, "?inline=1")), {
      params: { pageId: PAGE, attachmentId: img.value.id },
    });
    const docRes = await GET(new Request(urlFor(PAGE, doc.value.id, "?inline=1")), {
      params: { pageId: PAGE, attachmentId: doc.value.id },
    });

    expect(imgRes.headers.get("Content-Disposition")!.startsWith("inline;")).toBe(true);
    expect(docRes.headers.get("Content-Disposition")!.startsWith("attachment;")).toBe(true);
  });

  it("R4.7: DELETE removes the object and row; a following GET is 404", async () => {
    const w = makeWorld();
    const up = await w.service.upload(PAGE, { name: "a.txt", type: "text/plain", bytes: bytesOf(10) });
    if (!up.ok) throw new Error("setup failed");

    const del = await DELETE(new Request(urlFor(PAGE, up.value.id), { method: "DELETE" }), {
      params: { pageId: PAGE, attachmentId: up.value.id },
    });
    expect(del.status).toBe(200);
    expect(await del.json()).toEqual({ ok: true });
    expect(w.objects.size).toBe(0);
    expect(w.rows.size).toBe(0);

    const get = await GET(new Request(urlFor(PAGE, up.value.id)), {
      params: { pageId: PAGE, attachmentId: up.value.id },
    });
    expect(get.status).toBe(404);
  });

  it("R4.6: GET by a caller without access is 403", async () => {
    const w = makeWorld({ [PAGE]: "none" });
    const res = await GET(new Request(urlFor(PAGE, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")), {
      params: { pageId: PAGE, attachmentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
    });

    expect(res.status).toBe(403);
    expect(w.objects.size).toBe(0);
  });
});
