"use client";

import { useId, useRef, useState } from "react";
import type { AttachmentDto, AttachmentErrorBody } from "@/lib/services/attachments/types";
import { attachmentsUrl, attachmentUrl } from "@/lib/services/attachments/types";
import { MAX_ATTACHMENT_BYTES } from "@/lib/services/attachments/rules";

const NETWORK_MESSAGE = "Couldn't reach the server. Check your connection and try again.";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** "512 B", "1.5 KB", "24.0 MB". */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Read the server's error message, or fall back to the connection message. */
async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as Partial<AttachmentErrorBody> | null;
    const message = body?.error?.message;
    if (typeof message === "string" && message.length > 0) return message;
  } catch {
    // Unparseable body: fall through.
  }
  return NETWORK_MESSAGE;
}

type Outcome<T> = { ok: true; value: T } | { ok: false; message: string };

async function fetchList(pageId: string): Promise<Outcome<AttachmentDto[]>> {
  try {
    const response = await fetch(attachmentsUrl(pageId), { method: "GET" });
    if (!response.ok) return { ok: false, message: await readErrorMessage(response) };
    const body = (await response.json()) as { attachments?: AttachmentDto[] } | null;
    if (!body || !Array.isArray(body.attachments)) {
      return { ok: false, message: NETWORK_MESSAGE };
    }
    return { ok: true, value: body.attachments };
  } catch {
    return { ok: false, message: NETWORK_MESSAGE };
  }
}

async function postFile(pageId: string, file: File): Promise<Outcome<AttachmentDto>> {
  try {
    const form = new FormData();
    form.append("file", file);
    const response = await fetch(attachmentsUrl(pageId), { method: "POST", body: form });
    if (!response.ok) return { ok: false, message: await readErrorMessage(response) };
    const body = (await response.json()) as { attachment?: AttachmentDto } | null;
    if (!body || !body.attachment) return { ok: false, message: NETWORK_MESSAGE };
    return { ok: true, value: body.attachment };
  } catch {
    return { ok: false, message: NETWORK_MESSAGE };
  }
}

async function deleteAttachment(pageId: string, id: string): Promise<Outcome<null>> {
  try {
    const response = await fetch(attachmentUrl(pageId, id), { method: "DELETE" });
    if (!response.ok) return { ok: false, message: await readErrorMessage(response) };
    return { ok: true, value: null };
  } catch {
    return { ok: false, message: NETWORK_MESSAGE };
  }
}

/** Quick checks that save a round trip. The server stays authoritative. */
function precheck(file: File): string | null {
  if (file.size === 0) return `${file.name} is empty. Empty files are not accepted.`;
  if (file.size > MAX_ATTACHMENT_BYTES) return `${file.name} is larger than 25 megabytes.`;
  return null;
}

// ---------------------------------------------------------------------------
// Row
// ---------------------------------------------------------------------------

function AttachmentItem({
  pageId,
  attachment,
  canEdit,
  confirming,
  deleting,
  busy,
  error,
  previewFailed,
  onPreviewError,
  onAskDelete,
  onCancelDelete,
  onConfirmDelete,
}: {
  pageId: string;
  attachment: AttachmentDto;
  canEdit: boolean;
  confirming: boolean;
  deleting: boolean;
  /** Any request (upload or delete) is in flight. */
  busy: boolean;
  error: string | null;
  previewFailed: boolean;
  onPreviewError: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}) {
  const { filename, sizeBytes, isImage, id } = attachment;
  const downloadHref = attachmentUrl(pageId, id);

  const downloadLink = (
    <a
      href={downloadHref}
      download
      aria-label={`Download ${filename}`}
      className="rounded-pill px-3 py-1 text-xs font-semibold text-sky-deep hover:bg-sky-softer"
    >
      Download
    </a>
  );

  const deleteButton = canEdit ? (
    <button
      type="button"
      onClick={onAskDelete}
      disabled={busy}
      aria-label={`Delete ${filename}`}
      className="rounded-pill px-3 py-1 text-xs text-ink-muted hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
    >
      Delete
    </button>
  ) : null;

  return (
    <li className="space-y-2 rounded-xl border border-sky-soft bg-white p-3">
      {isImage ? (
        <div className="space-y-2">
          {previewFailed ? (
            <p className="rounded-xl bg-sky-softer px-3 py-6 text-center text-sm text-ink-muted">
              Preview unavailable
            </p>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={attachmentUrl(pageId, id, true)}
              alt={filename}
              loading="lazy"
              className="h-auto max-w-full"
              onError={onPreviewError}
            />
          )}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate font-semibold" title={filename}>
              {filename}
            </span>
            <span className="text-xs text-ink-muted">{formatSize(sizeBytes)}</span>
            {downloadLink}
            {deleteButton}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span aria-hidden="true" className="text-xl">
            📄
          </span>
          <span className="min-w-0 flex-1 truncate font-semibold" title={filename}>
            {filename}
          </span>
          <span className="text-xs text-ink-muted">{formatSize(sizeBytes)}</span>
          {downloadLink}
          {deleteButton}
        </div>
      )}

      {confirming ? (
        <div
          role="alertdialog"
          aria-label={`Delete ${filename}`}
          className="space-y-1.5 rounded-xl bg-rose-50 p-2 text-xs text-rose-800"
        >
          <p>Delete “{filename}”? This can&apos;t be undone.</p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onConfirmDelete}
              className="rounded-pill bg-rose-500 px-3 py-1 font-semibold text-white hover:bg-rose-600 disabled:opacity-50"
            >
              {deleting ? "Deleting…" : "Delete"}
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={onCancelDelete}
              className="btn-ghost px-3 py-1 text-xs"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-rose-600">
          {error}
        </p>
      ) : null}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export function AttachmentPanel({
  pageId,
  initialAttachments,
  initialError = null,
  canEdit,
}: {
  pageId: string;
  initialAttachments: AttachmentDto[];
  /** Set when the server could not load the list. */
  initialError?: string | null;
  /** False for view-only recipients: hides upload and delete. */
  canEdit: boolean;
}) {
  const [attachments, setAttachments] = useState<AttachmentDto[]>(initialAttachments);
  const [loadError, setLoadError] = useState<string | null>(initialError);
  const [reloading, setReloading] = useState(false);

  const [uploadingName, setUploadingName] = useState<string | null>(null);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);

  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [itemErrors, setItemErrors] = useState<Record<string, string>>({});
  const [failedPreviews, setFailedPreviews] = useState<ReadonlySet<string>>(new Set());

  const inputRef = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const inputId = useId();

  const uploading = uploadingName !== null;
  const busy = uploading || deletingId !== null;

  async function reload() {
    setReloading(true);
    setLoadError(null);
    const result = await fetchList(pageId);
    if (result.ok) {
      setAttachments(result.value);
      setItemErrors({});
      setConfirmId(null);
    } else {
      setLoadError(result.message);
    }
    setReloading(false);
  }

  async function handleFiles(list: FileList | null) {
    // Copy first: clearing the input empties the live FileList.
    const files = list ? Array.from(list) : [];
    // Clear so the same file can be chosen again.
    if (inputRef.current) inputRef.current.value = "";
    if (files.length === 0) return;

    setUploadErrors([]);
    const failures: string[] = [];

    for (const file of files) {
      const problem = precheck(file);
      if (problem) {
        failures.push(problem);
        setUploadErrors([...failures]);
        continue;
      }

      setUploadingName(file.name);
      const result = await postFile(pageId, file);
      if (result.ok) {
        setAttachments((prev) => [...prev, result.value]);
      } else {
        failures.push(`${file.name}: ${result.message}`);
        setUploadErrors([...failures]);
      }
    }
    setUploadingName(null);
  }

  async function confirmDelete(id: string) {
    setDeletingId(id);
    setItemErrors((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    const result = await deleteAttachment(pageId, id);
    if (result.ok) {
      setAttachments((prev) => prev.filter((a) => a.id !== id));
      setConfirmId(null);
    } else {
      setItemErrors((prev) => ({ ...prev, [id]: result.message }));
    }
    setDeletingId(null);
  }

  function markPreviewFailed(id: string) {
    setFailedPreviews((prev) => new Set(prev).add(id));
  }

  return (
    <section aria-labelledby={headingId} className="card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="text-lg font-bold">
          Attachments{" "}
          <span className="text-sm font-normal text-ink-muted">({attachments.length})</span>
        </h2>

        {canEdit ? (
          <div>
            <input
              ref={inputRef}
              id={inputId}
              type="file"
              multiple
              hidden
              tabIndex={-1}
              aria-label="Choose files to attach"
              onChange={(event) => void handleFiles(event.target.files)}
            />
            <button
              type="button"
              disabled={busy || reloading}
              onClick={() => inputRef.current?.click()}
              className="btn-primary px-4 py-1.5 text-sm"
            >
              {uploading ? "Uploading…" : "Attach files"}
            </button>
          </div>
        ) : null}
      </div>

      <div aria-live="polite">
        {uploadingName ? (
          <p role="status" className="text-sm text-ink-muted">
            Uploading {uploadingName}…
          </p>
        ) : null}
      </div>

      {uploadErrors.length > 0 ? (
        <div
          role="alert"
          className="space-y-1 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700"
        >
          <ul className="space-y-0.5">
            {uploadErrors.map((message, index) => (
              <li key={`${index}-${message}`}>{message}</li>
            ))}
          </ul>
          {uploading ? null : (
            <button
              type="button"
              onClick={() => setUploadErrors([])}
              className="text-xs font-semibold underline"
            >
              Dismiss
            </button>
          )}
        </div>
      ) : null}

      {reloading ? (
        <p role="status" className="text-sm text-ink-muted">
          Loading attachments…
        </p>
      ) : loadError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700"
        >
          <span className="flex-1">{loadError}</span>
          <button type="button" onClick={() => void reload()} className="btn-ghost px-3 py-1 text-xs">
            Reload
          </button>
        </div>
      ) : attachments.length === 0 ? (
        <div className="rounded-xl bg-sky-softer p-4 text-center text-sm text-ink-muted">
          <p className="font-semibold text-ink">No attachments yet</p>
          {canEdit ? (
            <p className="mt-1">Use “Attach files” to add images, PDFs and other files.</p>
          ) : null}
        </div>
      ) : (
        <ul className="space-y-2">
          {attachments.map((attachment) => (
            <AttachmentItem
              key={attachment.id}
              pageId={pageId}
              attachment={attachment}
              canEdit={canEdit}
              confirming={confirmId === attachment.id}
              deleting={deletingId === attachment.id}
              busy={busy}
              error={itemErrors[attachment.id] ?? null}
              previewFailed={failedPreviews.has(attachment.id)}
              onPreviewError={() => markPreviewFailed(attachment.id)}
              onAskDelete={() => {
                setItemErrors((prev) => {
                  const next = { ...prev };
                  delete next[attachment.id];
                  return next;
                });
                setConfirmId(attachment.id);
              }}
              onCancelDelete={() => setConfirmId(null)}
              onConfirmDelete={() => void confirmDelete(attachment.id)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
