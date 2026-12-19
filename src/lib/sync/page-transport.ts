/**
 * SyncTransport backed by the page Server Actions. A thrown error means the
 * request never reached the server (connectivity), which is reported as
 * "offline" so the retry machinery takes over.
 */

import {
  createConflictCopyAction,
  loadPageAction,
  saveContentAction,
} from "@/app/notes/[pageId]/actions";
import type { SyncTransport } from "./page-sync";

export function createPageTransport(pageId: string): SyncTransport {
  return {
    async save(content, expectedVersion) {
      try {
        const result = await saveContentAction(pageId, content, expectedVersion);
        if (result.ok) return { kind: "saved", version: result.version };
        switch (result.code) {
          case "conflict":
            return { kind: "conflict" };
          case "service_unavailable":
          case "timeout":
            return { kind: "unavailable", message: result.message };
          default:
            return { kind: "rejected", message: result.message };
        }
      } catch {
        return { kind: "offline" };
      }
    },

    async load() {
      try {
        const result = await loadPageAction(pageId);
        if (result.ok) return { ok: true, doc: result.doc, version: result.version };
        return { ok: false, message: result.message };
      } catch {
        return { ok: false, message: "Couldn't reach the server. Check your connection." };
      }
    },

    async createCopy(content) {
      try {
        const result = await createConflictCopyAction(pageId, content);
        if (result.ok) return { ok: true, title: result.title };
        return { ok: false, message: result.message };
      } catch {
        return { ok: false, message: "Couldn't reach the server. Check your connection." };
      }
    },
  };
}
