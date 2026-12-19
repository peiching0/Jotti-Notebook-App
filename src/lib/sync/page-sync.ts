/**
 * Sync_Service client for one page: saving, offline retention, retry and
 * conflict handling. Framework-free; the editor wires it to React.
 *
 * Requirements
 *   9.1  content is persisted within 3 s (the autosaver calls `save`)
 *   9.2  a failed save keeps the content locally and says so
 *   9.4  after a connectivity failure, retry when connectivity returns, up to
 *        5 times
 *   9.5  after 5 failed retries keep the content and say synchronization has
 *        not completed
 *   9.7  a write based on an old version never overwrites a newer one; both
 *        versions are kept and the student decides
 *
 * Every attempt first writes the content to the local outbox, so nothing the
 * student typed is lost if the request, the tab or the network fails.
 */

import type { AutosaveSaveResult } from "./autosave";
import {
  resolveKeepBoth,
  resolveKeepLocal,
  resolveKeepRemote,
  type Conflict,
} from "./conflict";
import type { Outbox, OutboxStatus } from "./outbox";
import {
  canRetry,
  initialRetryState,
  nextRetryState,
  type RetryState,
} from "./retry";

export type SaveTransportResult =
  | { kind: "saved"; version: number }
  /** Another device saved a newer version first. */
  | { kind: "conflict" }
  /** The server refused the content; retrying will not help. */
  | { kind: "rejected"; message: string }
  /** The server was reachable but could not save right now. */
  | { kind: "unavailable"; message: string }
  /** The request did not reach the server (connectivity). */
  | { kind: "offline" };

export interface SyncTransport {
  save(content: unknown, expectedVersion: number): Promise<SaveTransportResult>;
  load(): Promise<
    { ok: true; doc: unknown; version: number } | { ok: false; message: string }
  >;
  /** Save `content` as a separate page so it is not lost. */
  createCopy(
    content: unknown
  ): Promise<{ ok: true; title: string } | { ok: false; message: string }>;
}

export type SyncPhase =
  | "idle"
  | "saving"
  /** A save failed but the server is reachable; it will be tried again. */
  | "error"
  /** No connection; waiting to retry when it returns. */
  | "offline"
  /** All retries used; content is kept locally. */
  | "exhausted"
  | "conflict";

export interface SyncState {
  phase: SyncPhase;
  /** Message for the student, for every phase except idle and saving. */
  message?: string;
  /** Present in the conflict phase: the content kept from this device. */
  conflict?: { local: unknown };
}

export type ConflictChoice = "keep-mine" | "keep-theirs" | "keep-both";

export type ResolveResult =
  | {
      ok: true;
      /** Replace the editor content with this, when present. */
      replaceContent?: unknown;
      notice?: string;
    }
  | { ok: false; message: string };

export interface PageSyncOptions {
  userId: string;
  pageId: string;
  /** Server version of the content the editor was loaded with. */
  initialVersion: number;
  /** The editor's current content (canonical document). */
  getContent: () => unknown;
  transport: SyncTransport;
  outbox: Outbox;
  now?: () => Date;
  onState?: (state: SyncState) => void;
  /** Called when a reconnect retry saved the latest content. */
  onRecovered?: () => void;
}

export const MESSAGES = {
  offline:
    "You're offline. Your changes are kept on this device and will sync when you reconnect.",
  exhausted:
    "Synchronization has not completed. Your changes are kept on this device.",
  unavailable:
    "Your changes were not saved yet. They are kept and will be tried again.",
  conflict:
    "This page was changed on another device. Both versions are kept. Choose what to do.",
} as const;

export function createPageSync(options: PageSyncOptions) {
  const { userId, pageId, transport, outbox } = options;
  const now = options.now ?? (() => new Date());

  let version = options.initialVersion;
  let retry: RetryState = initialRetryState;
  let running = false;
  let state: SyncState = { phase: "idle" };
  let conflictLocal: unknown;

  function emit(next: SyncState) {
    state = next;
    options.onState?.(next);
  }

  /** Outbox writes are a safety net; their failure must not block saving. */
  async function remember(content: unknown, baseVersion: number, status: OutboxStatus) {
    try {
      await outbox.put({
        userId,
        pageId,
        content,
        baseVersion,
        status,
        queuedAt: now().toISOString(),
        retriesUsed: retry.phase === "idle" ? 0 : retry.retriesUsed,
      });
    } catch {
      // The editor still holds the content.
    }
  }

  async function forget() {
    try {
      await outbox.remove(userId, pageId);
    } catch {
      // nothing to do
    }
  }

  async function attempt(kind: "normal" | "retry"): Promise<AutosaveSaveResult> {
    const content = options.getContent();
    const baseVersion = version;

    await remember(content, baseVersion, "pending");
    emit({ phase: "saving" });

    let result: SaveTransportResult;
    try {
      result = await transport.save(content, baseVersion);
    } catch {
      result = { kind: "offline" };
    }

    switch (result.kind) {
      case "saved": {
        version = result.version;
        retry = nextRetryState(retry, { type: "save_succeeded" });
        await forget();
        emit({ phase: "idle" });
        return "saved";
      }

      case "conflict": {
        conflictLocal = content;
        await remember(content, baseVersion, "conflict");
        emit({
          phase: "conflict",
          message: MESSAGES.conflict,
          conflict: { local: content },
        });
        return "halt";
      }

      case "rejected": {
        await remember(content, baseVersion, "rejected");
        emit({ phase: "error", message: result.message });
        // Retrying identical content cannot succeed; the next edit tries again.
        return "halt";
      }

      case "unavailable": {
        emit({ phase: "error", message: MESSAGES.unavailable });
        return "failed";
      }

      case "offline": {
        retry = nextRetryState(retry, {
          type: kind === "retry" ? "retry_failed" : "save_failed_offline",
        });
        if (retry.phase === "exhausted") {
          await remember(content, baseVersion, "exhausted");
          emit({ phase: "exhausted", message: MESSAGES.exhausted });
        } else {
          await remember(content, baseVersion, "pending");
          emit({ phase: "offline", message: MESSAGES.offline });
        }
        // Waiting for connectivity (or for the next edit), not a timer.
        return "halt";
      }
    }
  }

  return {
    /** The autosaver's save callback. Never runs two saves at once. */
    async save(): Promise<AutosaveSaveResult> {
      if (running) return "failed";
      running = true;
      try {
        return await attempt("normal");
      } finally {
        running = false;
      }
    },

    /**
     * Connectivity returned: retry the retained content. Does nothing when
     * nothing is waiting, a save is already running, or the 5 retries are
     * used up (R9.4, R9.5).
     */
    async retryOnReconnect(): Promise<AutosaveSaveResult | "skipped"> {
      if (running || !canRetry(retry)) return "skipped";
      running = true;
      try {
        const result = await attempt("retry");
        if (result === "saved") options.onRecovered?.();
        return result;
      } finally {
        running = false;
      }
    },

    getVersion: () => version,

    /** Adopt a server version after the editor was refreshed from the server. */
    adoptVersion(next: number) {
      version = next;
      retry = initialRetryState;
      emit({ phase: "idle" });
    },

    /** Base the next save on a restored outbox entry's version. */
    restoreVersion(next: number) {
      version = next;
    },

    getState: () => state,
    getRetryState: () => retry,

    /** R9.7: the student's choice after a conflict. */
    async resolveConflict(choice: ConflictChoice): Promise<ResolveResult> {
      if (state.phase !== "conflict") {
        return { ok: false, message: "There is no conflict to resolve." };
      }
      const remote = await transport.load();
      if (!remote.ok) return { ok: false, message: remote.message };

      const conflict: Conflict<unknown> = {
        baseVersion: version,
        local: conflictLocal,
        remote: { version: remote.version, content: remote.doc },
      };

      if (choice === "keep-theirs") {
        const kept = resolveKeepRemote(conflict);
        version = kept.version;
        retry = initialRetryState;
        await forget();
        emit({ phase: "idle" });
        return { ok: true, replaceContent: kept.content };
      }

      if (choice === "keep-both") {
        const copy = await transport.createCopy(conflict.local);
        if (!copy.ok) return { ok: false, message: copy.message };
        const { current } = resolveKeepBoth(conflict);
        version = current.version;
        retry = initialRetryState;
        await forget();
        emit({ phase: "idle" });
        return {
          ok: true,
          replaceContent: current.content,
          notice: `Your version was kept as a separate page: "${copy.title}".`,
        };
      }

      // keep-mine: overwrite, but only as an explicit choice, and still
      // against the version just read so a newer change is never lost silently.
      const write = resolveKeepLocal(conflict);
      let result: SaveTransportResult;
      try {
        result = await transport.save(write.content, write.baseVersion);
      } catch {
        result = { kind: "offline" };
      }
      if (result.kind === "saved") {
        version = result.version;
        retry = initialRetryState;
        await forget();
        emit({ phase: "idle" });
        return { ok: true };
      }
      if (result.kind === "conflict") {
        return {
          ok: false,
          message: "The page changed again while you were deciding. Please choose again.",
        };
      }
      return {
        ok: false,
        message:
          result.kind === "offline"
            ? MESSAGES.offline
            : result.kind === "rejected" || result.kind === "unavailable"
              ? result.message
              : MESSAGES.unavailable,
      };
    },
  };
}

export type PageSync = ReturnType<typeof createPageSync>;
