import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_FILENAME_LENGTH,
  INLINE_IMAGE_TYPES,
  checkUploadSize,
  detectImageType,
  isInlineImageType,
  sanitizeContentType,
  sanitizeFilename,
  storageFileName,
} from "./rules";

const MAX = 26_214_400;

const sizeArb = fc.oneof(
  fc.integer({ min: -5, max: 60_000_000 }),
  fc.constantFrom(0, 1, 26_214_399, 26_214_400, 26_214_401),
);

// Feature: student-digital-notebook, Property 12: Attachment size gate
// Validates: Requirements 4.1, 4.2, 4.3, 4.4
describe("Property 12: Attachment size gate", () => {
  it("MAX_ATTACHMENT_BYTES is 25 MB", () => {
    expect(MAX_ATTACHMENT_BYTES).toBe(MAX);
  });

  it("accepts iff 0 < size <= 25 MB, with the right reason otherwise", () => {
    fc.assert(
      fc.property(sizeArb, (size) => {
        const result = checkUploadSize(size);
        expect(result.ok).toBe(size > 0 && size <= MAX);
        if (size === 0) expect(result).toEqual({ ok: false, reason: "empty" });
        if (size > MAX) expect(result).toEqual({ ok: false, reason: "too_large" });
        if (size < 0) expect(result).toEqual({ ok: false, reason: "invalid" });
      }),
    );
  });

  it("honours a custom maxBytes", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }),
        fc.integer({ min: -5, max: 1100 }),
        (maxBytes, size) => {
          const result = checkUploadSize(size, maxBytes);
          expect(result.ok).toBe(size > 0 && size <= maxBytes);
          if (size > maxBytes) {
            expect(result).toEqual({ ok: false, reason: "too_large" });
          }
        },
      ),
    );
  });

  it("rejects NaN, Infinity, negatives and non-integers as invalid", () => {
    for (const bad of [NaN, Infinity, -Infinity, -1, 1.5]) {
      expect(checkUploadSize(bad)).toEqual({ ok: false, reason: "invalid" });
    }
  });
});

describe("isInlineImageType", () => {
  it("accepts raster types and rejects SVG and others", () => {
    for (const t of INLINE_IMAGE_TYPES) expect(isInlineImageType(t)).toBe(true);
    expect(isInlineImageType("image/svg+xml")).toBe(false);
    expect(isInlineImageType("text/html")).toBe(false);
    expect(isInlineImageType("")).toBe(false);
  });
});

describe("detectImageType", () => {
  const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

  it("detects PNG", () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    expect(detectImageType(bytes)).toBe("image/png");
  });

  it("detects JPEG", () => {
    expect(detectImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]))).toBe(
      "image/jpeg",
    );
  });

  it("detects GIF87a and GIF89a", () => {
    expect(detectImageType(new Uint8Array(ascii("GIF87a\x01\x00")))).toBe("image/gif");
    expect(detectImageType(new Uint8Array(ascii("GIF89a\x01\x00")))).toBe("image/gif");
  });

  it("detects WebP", () => {
    const bytes = new Uint8Array([
      ...ascii("RIFF"),
      0x24,
      0,
      0,
      0,
      ...ascii("WEBPVP8 "),
    ]);
    expect(detectImageType(bytes)).toBe("image/webp");
  });

  it("returns null for RIFF files that are not WebP", () => {
    const bytes = new Uint8Array([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WAVEfmt ")]);
    expect(detectImageType(bytes)).toBeNull();
  });

  it("returns null for SVG, HTML, empty and short input", () => {
    expect(detectImageType(new Uint8Array(ascii("<svg xmlns='x'></svg>")))).toBeNull();
    expect(detectImageType(new Uint8Array(ascii("<!doctype html><html>")))).toBeNull();
    expect(detectImageType(new Uint8Array([]))).toBeNull();
    expect(detectImageType(new Uint8Array([0x89, 0x50, 0x4e]))).toBeNull();
  });

  it("returns null for a wrong PNG signature", () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0b, 0, 0]);
    expect(detectImageType(bytes)).toBeNull();
  });

  it("never throws on arbitrary input", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 40 }), (bytes) => {
        const result = detectImageType(bytes);
        expect(result === null || isInlineImageType(result)).toBe(true);
      }),
    );
  });
});

describe("sanitizeContentType", () => {
  it("lowercases and strips parameters", () => {
    expect(sanitizeContentType("IMAGE/PNG; charset=x")).toBe("image/png");
    expect(sanitizeContentType("text/html")).toBe("text/html");
    expect(sanitizeContentType("image/svg+xml")).toBe("image/svg+xml");
  });

  it("falls back to application/octet-stream", () => {
    const fallback = "application/octet-stream";
    expect(sanitizeContentType("weird")).toBe(fallback);
    expect(sanitizeContentType("")).toBe(fallback);
    expect(sanitizeContentType(null)).toBe(fallback);
    expect(sanitizeContentType(undefined)).toBe(fallback);
    expect(sanitizeContentType("a/b/c")).toBe(fallback);
    expect(sanitizeContentType("a b/c")).toBe(fallback);
    expect(sanitizeContentType(`text/${"x".repeat(200)}`)).toBe(fallback);
  });
});

describe("sanitizeFilename", () => {
  it("strips directory parts", () => {
    expect(sanitizeFilename("..\\..\\evil.txt")).toBe("evil.txt");
    expect(sanitizeFilename("../../evil.txt")).toBe("evil.txt");
    expect(sanitizeFilename("a/b/c.pdf")).toBe("c.pdf");
  });

  it("removes control and reserved characters", () => {
    expect(sanitizeFilename("a\u0000b\u001fc\u007fd.txt")).toBe("abcd.txt");
    expect(sanitizeFilename('a<b>c:d"e|f?g*h.txt')).toBe("abcdefgh.txt");
  });

  it("collapses whitespace and trims", () => {
    expect(sanitizeFilename("  spaced   out .txt ")).toBe("spaced out .txt");
  });

  it("keeps non-ASCII letters", () => {
    expect(sanitizeFilename("résumé.pdf")).toBe("résumé.pdf");
    expect(sanitizeFilename("日本語.txt")).toBe("日本語.txt");
  });

  it('returns "file" for empty or dots-only names', () => {
    for (const n of ["", "..", "...", ".", "a/b/", "  ", "<>"]) {
      expect(sanitizeFilename(n)).toBe("file");
    }
  });

  it("shortens long names but keeps the extension", () => {
    const result = sanitizeFilename(`${"a".repeat(400)}.pdf`);
    expect(result.length).toBeLessThanOrEqual(MAX_FILENAME_LENGTH);
    expect(result.endsWith(".pdf")).toBe(true);
    expect(sanitizeFilename("b".repeat(400)).length).toBeLessThanOrEqual(255);
  });
});

describe("storageFileName", () => {
  it("replaces unsafe characters", () => {
    expect(storageFileName("résumé.pdf")).toMatch(/^[A-Za-z0-9._-]+$/);
    const result = storageFileName("my file (1).PDF");
    expect(result).toMatch(/^[A-Za-z0-9._-]+$/);
    expect(result.endsWith(".PDF")).toBe(true);
    expect(result).not.toMatch(/__/);
  });

  it("never starts with a dot or underscore and is never empty", () => {
    for (const n of ["", ".", "..", "___", "._.", ".hidden", "_x.txt", "日本語"]) {
      const result = storageFileName(n);
      expect(result.length).toBeGreaterThan(0);
      expect(result).not.toMatch(/^[._]/);
    }
    expect(storageFileName("")).toBe("file");
    expect(storageFileName("...")).toBe("file");
  });

  it("limits length to 100 and keeps the extension", () => {
    const result = storageFileName(`${"a".repeat(300)}.pdf`);
    expect(result.length).toBeLessThanOrEqual(100);
    expect(result.endsWith(".pdf")).toBe(true);
  });
});

describe("file name properties", () => {
  const nameArb = fc.oneof(
    fc.string({ maxLength: 400 }),
    fc.fullUnicodeString({ maxLength: 400 }),
    fc.constantFrom("..", "../..", "a\\b", "\u0000", "   ", ".pdf"),
  );

  it("sanitizeFilename output is non-empty, short, and free of separators and control characters", () => {
    fc.assert(
      fc.property(nameArb, (name) => {
        const result = sanitizeFilename(name);
        expect(result.length).toBeGreaterThan(0);
        expect(result.length).toBeLessThanOrEqual(MAX_FILENAME_LENGTH);
        expect(result).not.toMatch(/[/\\]/);
        // eslint-disable-next-line no-control-regex
        expect(result).not.toMatch(/[\u0000-\u001f\u007f]/);
        expect(result).not.toBe(".");
        expect(result).not.toBe("..");
      }),
    );
  });

  it("storageFileName output is safe, short, and starts with an alphanumeric", () => {
    fc.assert(
      fc.property(nameArb, (name) => {
        const result = storageFileName(name);
        expect(result.length).toBeLessThanOrEqual(100);
        expect(result === "file" || /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(result)).toBe(true);
      }),
    );
  });
});
