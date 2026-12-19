"use client";

import { useState } from "react";
import type { ExportFormat, ExportItemType } from "@/lib/export/types";

const GENERIC_ERROR = "The export could not be created. Please try again.";

const FORMAT_LABEL: Record<ExportFormat, string> = {
  md: "Markdown",
  pdf: "PDF",
};

/** The file name from a Content-Disposition header, or null. */
function filenameFrom(header: string | null): string | null {
  if (!header) return null;
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (encoded?.[1]) {
    try {
      return decodeURIComponent(encoded[1]);
    } catch {
      // Fall through to the plain form.
    }
  }
  const plain = /filename="([^"]*)"/i.exec(header);
  return plain?.[1] ? plain[1] : null;
}

async function messageFrom(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { message?: unknown } };
    const message = body.error?.message;
    return typeof message === "string" && message.length > 0 ? message : GENERIC_ERROR;
  } catch {
    return GENERIC_ERROR;
  }
}

interface ExportButtonProps {
  itemType: ExportItemType;
  itemId: string;
  itemName: string;
  format: ExportFormat;
}

/**
 * One export download. Fetches the file so a refusal shows its message in
 * place instead of navigating to a JSON page (R11.1, R11.2, R11.4).
 */
export function ExportButton({ itemType, itemId, itemName, format }: ExportButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = FORMAT_LABEL[format];

  async function download() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/export/${itemType}/${encodeURIComponent(itemId)}?format=${format}`,
        { credentials: "same-origin" }
      );
      if (!response.ok) {
        setError(await messageFrom(response));
        return;
      }
      const blob = await response.blob();
      const filename =
        filenameFrom(response.headers.get("Content-Disposition")) ?? `${itemName}.${format}`;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      setError(GENERIC_ERROR);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn-ghost px-3 py-1 text-xs"
        aria-label={`Export ${itemName} as ${label}`}
        disabled={busy}
        onClick={() => void download()}
      >
        {busy ? "Exporting…" : `Export ${label}`}
      </button>
      {error ? (
        <span role="alert" className="text-xs text-rose-600">
          {error}
        </span>
      ) : null}
    </>
  );
}

interface ExportLinksProps {
  itemType: ExportItemType;
  itemId: string;
  itemName: string;
}

/** The two export buttons for a notebook, section or page. */
export function ExportLinks({ itemType, itemId, itemName }: ExportLinksProps) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <ExportButton itemType={itemType} itemId={itemId} itemName={itemName} format="md" />
      <ExportButton itemType={itemType} itemId={itemId} itemName={itemName} format="pdf" />
    </span>
  );
}
