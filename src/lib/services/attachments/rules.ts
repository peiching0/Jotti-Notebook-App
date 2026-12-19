/**
 * Pure, dependency-free attachment rules (Requirements 4.1-4.4).
 * Safe to import from both server and client code.
 */

/** Largest accepted upload: 25 megabytes (Requirements 4.1, 4.3). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** Longest display file name we store. */
export const MAX_FILENAME_LENGTH = 255;

/** Longest storage-key-safe file name. */
const MAX_STORAGE_NAME_LENGTH = 100;

/** Longest extension (without the dot) preserved when shortening a name. */
const MAX_EXTENSION_LENGTH = 20;

export type SizeCheck =
  | { ok: true }
  | { ok: false; reason: "empty" | "too_large" | "invalid" };

/**
 * Size gate for uploads: accepted iff `size` is a finite integer with
 * 0 < size <= maxBytes (Requirements 4.1-4.4). Zero bytes is "empty",
 * anything above the limit is "too_large", and non-integers, negatives, NaN
 * and Infinity are "invalid".
 */
export function checkUploadSize(
  size: number,
  maxBytes: number = MAX_ATTACHMENT_BYTES,
): SizeCheck {
  if (!Number.isFinite(size) || !Number.isInteger(size) || size < 0) {
    return { ok: false, reason: "invalid" };
  }
  if (size === 0) return { ok: false, reason: "empty" };
  if (size > maxBytes) return { ok: false, reason: "too_large" };
  return { ok: true };
}

/** Raster image types that may be displayed inline. SVG is deliberately absent. */
export const INLINE_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;

export type InlineImageType = (typeof INLINE_IMAGE_TYPES)[number];

/** True iff the content type is one of the inline-displayable raster types. */
export function isInlineImageType(
  contentType: string,
): contentType is InlineImageType {
  return (INLINE_IMAGE_TYPES as readonly string[]).includes(contentType);
}

function startsWith(
  bytes: Uint8Array,
  signature: readonly number[],
  offset = 0,
): boolean {
  if (bytes.length < offset + signature.length) return false;
  for (let i = 0; i < signature.length; i++) {
    if (bytes[offset + i] !== signature[i]) return false;
  }
  return true;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const GIF87A_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61];
const GIF89A_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61];
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46];
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50];

/**
 * Detect an inline-able raster image from its leading bytes (magic numbers).
 * Returns null for anything else, including SVG, HTML, and empty or short
 * input. Never throws.
 */
export function detectImageType(bytes: Uint8Array): InlineImageType | null {
  if (startsWith(bytes, PNG_SIGNATURE)) return "image/png";
  if (startsWith(bytes, JPEG_SIGNATURE)) return "image/jpeg";
  if (startsWith(bytes, GIF87A_SIGNATURE) || startsWith(bytes, GIF89A_SIGNATURE)) {
    return "image/gif";
  }
  if (startsWith(bytes, RIFF_SIGNATURE) && startsWith(bytes, WEBP_SIGNATURE, 8)) {
    return "image/webp";
  }
  return null;
}

const CONTENT_TYPE_PATTERN = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/;

/**
 * Content type to store: lowercase `type/subtype` (letters, digits, and . + -
 * only) of at most 100 characters, with parameters such as "; charset=utf-8"
 * removed. Anything else becomes "application/octet-stream".
 */
export function sanitizeContentType(type: string | null | undefined): string {
  const fallback = "application/octet-stream";
  if (typeof type !== "string") return fallback;
  const essence = (type.split(";")[0] ?? "").trim().toLowerCase();
  if (essence.length === 0 || essence.length > 100) return fallback;
  return CONTENT_TYPE_PATTERN.test(essence) ? essence : fallback;
}

/** Shorten `name` to `max` UTF-16 units, keeping a short extension. */
function shortenKeepingExtension(name: string, max: number): string {
  if (name.length <= max) return name;
  const dot = name.lastIndexOf(".");
  const ext =
    dot > 0 && name.length - dot - 1 <= MAX_EXTENSION_LENGTH ? name.slice(dot) : "";
  let base = name.slice(0, max - ext.length);
  // Do not leave half of a surrogate pair at the cut.
  const last = base.charCodeAt(base.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) base = base.slice(0, -1);
  return base.trimEnd() + ext;
}

/**
 * Display file name to store with an attachment. Strips any directory part
 * (both / and \), control characters, and the characters < > : " | ? *,
 * collapses whitespace, and trims. Names longer than MAX_FILENAME_LENGTH are
 * shortened while keeping the extension. An empty or dots-only result is
 * "file". Non-ASCII letters are kept.
 */
export function sanitizeFilename(name: string): string {
  const lastSeparator = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  const leaf = lastSeparator >= 0 ? name.slice(lastSeparator + 1) : name;
  const cleaned = leaf
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const shortened = shortenKeepingExtension(cleaned, MAX_FILENAME_LENGTH);
  return /^\.*$/.test(shortened) ? "file" : shortened;
}

/**
 * ASCII-only, storage-key-safe version of a file name. Characters outside
 * [A-Za-z0-9._-] become "_", runs of "_" collapse, leading dots, underscores
 * and hyphens are stripped (nothing left gives "file"), and the result is at
 * most 100 characters with the extension kept.
 */
export function storageFileName(name: string): string {
  const safe = name
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._-]+/, "");
  if (safe.length === 0) return "file";
  const shortened = shortenKeepingExtension(safe, MAX_STORAGE_NAME_LENGTH);
  return shortened.length === 0 ? "file" : shortened;
}
