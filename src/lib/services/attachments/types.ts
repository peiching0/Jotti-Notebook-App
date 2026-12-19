/**
 * Shared attachment types. Safe to import from client components.
 */

/** What the browser sees for one attachment. */
export interface AttachmentDto {
  id: string;
  /** The original file name, as uploaded. */
  filename: string;
  contentType: string;
  sizeBytes: number;
  /** ISO timestamp. */
  createdAt: string;
  /** True for raster images that may be displayed inline (never SVG). */
  isImage: boolean;
}

/** Error body returned by the attachment HTTP routes. */
export interface AttachmentErrorBody {
  error: { code: string; message: string };
}

/** `/api/pages/:pageId/attachments` */
export const attachmentsUrl = (pageId: string) => `/api/pages/${pageId}/attachments`;

/** `/api/pages/:pageId/attachments/:attachmentId` (add `?inline=1` for images) */
export const attachmentUrl = (pageId: string, attachmentId: string, inline = false) =>
  `/api/pages/${pageId}/attachments/${attachmentId}${inline ? "?inline=1" : ""}`;
