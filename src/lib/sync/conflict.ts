/**
 * Pure model of optimistic-concurrency writes and conflict resolution.
 *
 * Requirement 9.7: when the same content item is modified on two devices since
 * the last successful sync, both versions are retained and the student is told
 * a conflicting change exists. Nothing here mutates its inputs.
 */

/** Content together with the server version that produced it. */
export interface VersionedContent<T> {
  version: number;
  content: T;
}

/** A write carrying the version it was based on (SQL: `... where version = base`). */
export interface PendingWrite<T> {
  baseVersion: number;
  content: T;
}

/** A rejected write. Both sides are retained (Requirement 9.7). */
export interface Conflict<T> {
  /** Version the local edit was based on. */
  baseVersion: number;
  /** The local (rejected) content, retained. */
  local: T;
  /** The server's current content, retained unchanged. */
  remote: VersionedContent<T>;
}

export type WriteOutcome<T> =
  | { kind: "applied"; server: VersionedContent<T> }
  | { kind: "conflict"; conflict: Conflict<T> };

/**
 * Applies a write only if it was based on the server's current version.
 * Any other base version (older or newer) is a conflict and leaves the server
 * state unchanged, so neither version is silently discarded (Requirement 9.7).
 */
export function applyWrite<T>(
  server: VersionedContent<T>,
  write: PendingWrite<T>
): WriteOutcome<T> {
  if (write.baseVersion === server.version) {
    return {
      kind: "applied",
      server: { version: server.version + 1, content: write.content },
    };
  }
  return {
    kind: "conflict",
    conflict: {
      baseVersion: write.baseVersion,
      local: write.content,
      remote: { version: server.version, content: server.content },
    },
  };
}

/**
 * Student keeps this device's content: a new write based on the remote version.
 * The remote content is overwritten only by this explicit choice (Requirement 9.7).
 */
export function resolveKeepLocal<T>(conflict: Conflict<T>): PendingWrite<T> {
  return { baseVersion: conflict.remote.version, content: conflict.local };
}

/**
 * Student keeps the other version: the remote content is returned and the local
 * content is discarded only by this explicit choice (Requirement 9.7).
 */
export function resolveKeepRemote<T>(conflict: Conflict<T>): VersionedContent<T> {
  return { version: conflict.remote.version, content: conflict.remote.content };
}

/**
 * Student keeps both: the local content becomes a separate copy and the remote
 * stays as is (Requirement 9.7).
 */
export function resolveKeepBoth<T>(
  conflict: Conflict<T>
): { copy: T; current: VersionedContent<T> } {
  return {
    copy: conflict.local,
    current: { version: conflict.remote.version, content: conflict.remote.content },
  };
}
