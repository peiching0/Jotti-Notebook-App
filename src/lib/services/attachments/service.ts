/**
 * Attachment_Service: files and images attached to a page.
 *
 * Requirements: 4.1-4.8.
 *
 *   - Upload is accepted only for more than 0 bytes and at most 25 MB, and a
 *     rejected upload changes nothing (R4.1, R4.3, R4.4).
 *   - The caller's access to the *page* is checked first for every operation.
 *     A caller with no access gets "not authorized" whether or not the
 *     attachment exists; "not found" is only ever shown to an authorized
 *     caller (R4.6, R4.8).
 *   - Images are recognized from their bytes, not from the name or the type
 *     the browser claims, and only real raster images are displayed inline
 *     (R4.2).
 *
 * Storage and the database both enforce access with Row Level Security, so
 * the checks here decide which message the student sees; they are not the
 * only guard.
 */

import { type Result, ok, err } from "@/lib/core/result";
import { isUuid, type StoreError } from "@/lib/services/organization/service";
import {
  MAX_ATTACHMENT_BYTES,
  checkUploadSize,
  detectImageType,
  isInlineImageType,
  sanitizeContentType,
  sanitizeFilename,
  storageFileName,
} from "./rules";
import type { AttachmentDto } from "./types";

export type PageAccess = "owner" | "edit" | "view" | "none";

export interface AttachmentRow {
  id: string;
  pageId: string;
  filename: string;
  storagePath: string;
  sizeBytes: number;
  contentType: string;
  createdAt: string;
}

export interface AttachmentStore {
  /** The caller's own access level on the page. */
  pageAccess(pageId: string): Promise<{ level: PageAccess; error: StoreError | null }>;
  list(pageId: string): Promise<{ rows: AttachmentRow[]; error: StoreError | null }>;
  get(
    pageId: string,
    attachmentId: string
  ): Promise<{ row: AttachmentRow | null; error: StoreError | null }>;
  insert(
    row: AttachmentRow
  ): Promise<{ row: AttachmentRow | null; error: StoreError | null }>;
  delete(
    pageId: string,
    attachmentId: string
  ): Promise<{ deleted: boolean; error: StoreError | null }>;
}

export interface BlobStore {
  upload(
    path: string,
    bytes: Uint8Array,
    contentType: string
  ): Promise<{ error: StoreError | null }>;
  download(path: string): Promise<{ bytes: Uint8Array | null; error: StoreError | null }>;
  /** Removing a file that is already gone counts as success. */
  remove(path: string): Promise<{ error: StoreError | null }>;
}

export interface UploadInput {
  name: string;
  /** The type the browser reported; it is not trusted. */
  type: string;
  bytes: Uint8Array;
}

export interface DownloadedAttachment {
  filename: string;
  contentType: string;
  isImage: boolean;
  bytes: Uint8Array;
}

export interface AttachmentServiceOptions {
  newId?: () => string;
}

const INSUFFICIENT_PRIVILEGE = "42501";

const notAuthorized = <T>() =>
  err<T>("not_authorized", "You are not authorized to access attachments on this page.");

const notFound = <T>() => err<T>("not_found", "That attachment was not found.", "attachment");

const unavailable = <T>() =>
  err<T>("service_unavailable", "We couldn't complete that request. Please try again.");

export function toDto(row: AttachmentRow): AttachmentDto {
  return {
    id: row.id,
    filename: row.filename,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    createdAt: row.createdAt,
    isImage: isInlineImageType(row.contentType),
  };
}

export function createAttachmentService(
  store: AttachmentStore,
  blobs: BlobStore,
  options: AttachmentServiceOptions = {}
) {
  const newId = options.newId ?? (() => crypto.randomUUID());

  /**
   * Authorization comes first, before any lookup of the attachment itself.
   * `write` additionally requires edit rights.
   */
  async function authorize(
    pageId: string,
    write: boolean
  ): Promise<Result<PageAccess>> {
    if (!isUuid(pageId)) return notAuthorized();
    const { level, error } = await store.pageAccess(pageId);
    if (error) return unavailable();
    if (level === "none") return notAuthorized();
    if (write && level === "view") return notAuthorized();
    return ok(level);
  }

  /** R4.1-R4.4. */
  async function upload(pageId: string, file: UploadInput): Promise<Result<AttachmentDto>> {
    const access = await authorize(pageId, true);
    if (!access.ok) return access;

    // The size is measured from the bytes received, not from a declared value.
    const size = checkUploadSize(file.bytes.length);
    if (!size.ok) {
      if (size.reason === "empty") {
        return err("validation", "Empty files are not accepted.", "file");
      }
      return err(
        "validation",
        `Files can be at most ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} megabytes.`,
        "size"
      );
    }

    // The bytes decide whether a file is an image. A claimed image type that
    // the bytes do not confirm is not stored as one, so it can never be shown
    // inline or served with an image type.
    const detected = detectImageType(file.bytes);
    const claimed = sanitizeContentType(file.type);
    const contentType =
      detected ?? (isInlineImageType(claimed) ? "application/octet-stream" : claimed);
    const filename = sanitizeFilename(file.name);

    const id = newId();
    const storagePath = `${pageId}/${id}-${storageFileName(filename)}`;

    const stored = await blobs.upload(storagePath, file.bytes, contentType);
    if (stored.error) {
      return stored.error.code === INSUFFICIENT_PRIVILEGE ? notAuthorized() : unavailable();
    }

    const inserted = await store.insert({
      id,
      pageId,
      filename,
      storagePath,
      sizeBytes: file.bytes.length,
      contentType,
      createdAt: new Date().toISOString(),
    });
    if (inserted.error || !inserted.row) {
      // Do not leave an orphaned file behind.
      await blobs.remove(storagePath).catch(() => undefined);
      return inserted.error && inserted.error.code !== INSUFFICIENT_PRIVILEGE
        ? unavailable()
        : notAuthorized();
    }
    return ok(toDto(inserted.row));
  }

  async function list(pageId: string): Promise<Result<AttachmentDto[]>> {
    const access = await authorize(pageId, false);
    if (!access.ok) return access;
    const { rows, error } = await store.list(pageId);
    if (error) return unavailable();
    return ok(rows.map(toDto));
  }

  /** R4.5, R4.6, R4.8. */
  async function download(
    pageId: string,
    attachmentId: string
  ): Promise<Result<DownloadedAttachment>> {
    const access = await authorize(pageId, false);
    if (!access.ok) return access;
    if (!isUuid(attachmentId)) return notFound();

    const { row, error } = await store.get(pageId, attachmentId);
    if (error) return unavailable();
    if (!row) return notFound();

    const { bytes, error: blobError } = await blobs.download(row.storagePath);
    if (blobError || !bytes) return unavailable();

    return ok({
      filename: row.filename,
      contentType: row.contentType,
      isImage: isInlineImageType(row.contentType),
      bytes,
    });
  }

  /**
   * R4.7, R4.6, R4.8. The stored file goes first: if removing the file fails
   * the attachment row stays, so the student can try again. Removing a file
   * that is already gone is not an error.
   */
  async function remove(pageId: string, attachmentId: string): Promise<Result<null>> {
    const access = await authorize(pageId, true);
    if (!access.ok) return access;
    if (!isUuid(attachmentId)) return notFound();

    const { row, error } = await store.get(pageId, attachmentId);
    if (error) return unavailable();
    if (!row) return notFound();

    const removedFile = await blobs.remove(row.storagePath);
    if (removedFile.error) return unavailable();

    const removedRow = await store.delete(pageId, attachmentId);
    if (removedRow.error) return unavailable();
    if (!removedRow.deleted) return notFound();
    return ok(null);
  }

  return { upload, list, download, remove };
}

export type AttachmentService = ReturnType<typeof createAttachmentService>;
