/**
 * Framework-free autosave scheduler.
 *
 * - Requirement 3.2: save automatically 3 s after the last edit.
 * - Requirement 3.3 / 9.1: when a save fails the unsaved content is retained and
 *   the save is retried on the next edit or after 10 s, whichever comes first.
 *
 * Timers are injected through {@link TimerApi} so the scheduler can be unit-tested
 * without real time. The save callback reads the latest content itself.
 */

/** Idle time after the last edit before a save starts (Requirement 3.2). */
export const AUTOSAVE_IDLE_MS = 3000;
/** Delay before a failed save is retried when no edit occurs (Requirements 3.3, 9.1). */
export const AUTOSAVE_RETRY_MS = 10000;
/** Upper bound between the first unsaved edit and the start of a save. */
export const AUTOSAVE_MAX_WAIT_MS = 10000;

export type AutosaveStatus = "saved" | "dirty" | "saving" | "failed" | "halted";
/** Outcome reported by the save callback. "failed" = auto-retry (10 s / next edit); "halt" = do not auto-retry (e.g. conflict, validation, waiting for connectivity). */
export type AutosaveSaveResult = "saved" | "failed" | "halt";

export interface TimerApi {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
  now(): number;
}

export const realTimers: TimerApi = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export interface AutosaverOptions {
  /** Persist the latest content. It reads the content itself. A thrown/rejected error counts as "failed". */
  save: () => Promise<AutosaveSaveResult>;
  onStatusChange?: (status: AutosaveStatus) => void;
  idleMs?: number;
  retryMs?: number;
  maxWaitMs?: number;
  timers?: TimerApi;
}

export interface Autosaver {
  /** Call on every content change. */
  notifyEdit(): void;
  /** Save now unless status is "saved"; resolves when the in-flight/triggered save finishes. */
  flush(): Promise<void>;
  /** An external actor persisted the latest content ("failed"/"halted" -> "saved"). Ignored otherwise. */
  acknowledgeSaved(): void;
  getStatus(): AutosaveStatus;
  /** Clear all timers; later calls are no-ops and no further status callbacks fire. */
  dispose(): void;
}

/** A scheduled timer. Wrapped so that any handle value (even 0/undefined) is distinguishable from "none". */
interface Scheduled {
  handle: unknown;
}

export function createAutosaver(options: AutosaverOptions): Autosaver {
  const idleMs = options.idleMs ?? AUTOSAVE_IDLE_MS;
  const retryMs = options.retryMs ?? AUTOSAVE_RETRY_MS;
  const maxWaitMs = options.maxWaitMs ?? AUTOSAVE_MAX_WAIT_MS;
  const timers = options.timers ?? realTimers;

  let status: AutosaveStatus = "saved";
  let disposed = false;
  /** Time of the first edit not yet covered by a save; bounds the idle delay (maxWait). */
  let firstEditAt: number | null = null;
  /** Time of the first edit made while a save was in flight, or null if none. */
  let editedDuringSaveAt: number | null = null;
  let idleTimer: Scheduled | null = null;
  let retryTimer: Scheduled | null = null;
  let inFlight: Promise<void> | null = null;

  function setStatus(next: AutosaveStatus): void {
    if (disposed || status === next) return;
    status = next;
    options.onStatusChange?.(next);
  }

  function clearIdle(): void {
    if (idleTimer) {
      timers.clear(idleTimer.handle);
      idleTimer = null;
    }
  }

  function clearRetry(): void {
    if (retryTimer) {
      timers.clear(retryTimer.handle);
      retryTimer = null;
    }
  }

  function clearTimers(): void {
    clearIdle();
    clearRetry();
  }

  /** (Re)start the idle timer: idleMs from now, but never later than maxWaitMs after the first unsaved edit. */
  function scheduleIdle(): void {
    clearIdle();
    const now = timers.now();
    const first = firstEditAt ?? now;
    const delay = Math.max(0, Math.min(idleMs, first + maxWaitMs - now));
    const scheduled: Scheduled = { handle: undefined };
    scheduled.handle = timers.set(onIdle, delay);
    idleTimer = scheduled;
  }

  function onIdle(): void {
    idleTimer = null;
    if (disposed) return;
    if (inFlight) {
      // Another save is needed once the in-flight one completes.
      editedDuringSaveAt ??= timers.now();
      return;
    }
    startSave();
  }

  function onRetry(): void {
    retryTimer = null;
    if (disposed || inFlight) return;
    startSave();
  }

  /** Start a save immediately. Callers must ensure no save is in flight. */
  function startSave(): void {
    clearTimers();
    editedDuringSaveAt = null;
    firstEditAt = null;
    setStatus("saving");
    let attempt: Promise<AutosaveSaveResult>;
    try {
      attempt = options.save();
    } catch (error) {
      attempt = Promise.reject(error);
    }
    // settleSave always continues asynchronously, so inFlight is set before it clears it.
    inFlight = settleSave(attempt);
  }

  async function settleSave(attempt: Promise<AutosaveSaveResult>): Promise<void> {
    let result: AutosaveSaveResult;
    try {
      result = await attempt;
    } catch {
      result = "failed";
    }
    inFlight = null;
    if (disposed) return;

    const editedAt = editedDuringSaveAt;
    editedDuringSaveAt = null;

    if (result === "failed" && editedAt !== null) {
      // Newer edit exists: retry immediately (Requirements 3.3, 9.1).
      startSave();
      return;
    }
    if (result === "failed") {
      setStatus("failed");
      const scheduled: Scheduled = { handle: undefined };
      scheduled.handle = timers.set(onRetry, retryMs);
      retryTimer = scheduled;
      return;
    }
    if (editedAt !== null) {
      // "saved" or "halt" with a newer edit: schedule a normal idle save for it.
      firstEditAt = editedAt;
      setStatus("dirty");
      scheduleIdle();
      return;
    }
    firstEditAt = null;
    setStatus(result === "saved" ? "saved" : "halted");
  }

  async function flush(): Promise<void> {
    if (disposed) return;
    if (inFlight) {
      await inFlight;
      if (disposed) return;
      if (status === "dirty") {
        // Edited during the save: save the follow-up now.
        startSave();
      }
      if (inFlight) await inFlight;
      return;
    }
    if (status === "saved") return;
    startSave();
    if (inFlight) await inFlight;
  }

  return {
    notifyEdit(): void {
      if (disposed) return;
      const now = timers.now();
      if (inFlight) {
        editedDuringSaveAt ??= now;
        return;
      }
      if (status === "failed") {
        // Retry on the next edit instead of waiting for the retry timer.
        startSave();
        return;
      }
      if (status !== "dirty" || firstEditAt === null) firstEditAt = now;
      setStatus("dirty");
      scheduleIdle();
    },

    flush,

    acknowledgeSaved(): void {
      if (disposed) return;
      if (status !== "failed" && status !== "halted") return;
      clearTimers();
      firstEditAt = null;
      setStatus("saved");
    },

    getStatus(): AutosaveStatus {
      return status;
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      clearTimers();
    },
  };
}
