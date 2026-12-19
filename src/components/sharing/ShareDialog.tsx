"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  listRecipientsAction,
  revokeShareAction,
  shareAction,
  updateShareLevelAction,
} from "@/app/sharing/actions";
import {
  isAccessLevel,
  type AccessLevel,
  type Recipient,
  type ShareItemType,
} from "@/lib/services/sharing/types";

interface ShareDialogProps {
  /** Start with the panel open and the recipient list loading. */
  defaultOpen?: boolean;
  itemType: ShareItemType;
  itemId: string;
  itemName: string;
}

type LoadState = "idle" | "loading" | "ready" | "error";

const LEVEL_OPTIONS: { value: AccessLevel; label: string }[] = [
  { value: "view", label: "View only" },
  { value: "edit", label: "Can edit" },
];

const GENERIC_ERROR = "Something went wrong. Please try again.";

function LevelOptions() {
  return (
    <>
      {LEVEL_OPTIONS.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </>
  );
}

/**
 * A "Share" button that opens an inline panel for sharing a notebook or page
 * with a classmate, listing who has access and letting the owner change or
 * remove it (R10.1, R10.5, R10.6).
 */
export function ShareDialog({ itemType, itemId, itemName, defaultOpen = false }: ShareDialogProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [recipients, setRecipients] = useState<Recipient[]>([]);

  const [email, setEmail] = useState("");
  const [level, setLevel] = useState<AccessLevel>("view");
  const [submitting, setSubmitting] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  const uid = useId();
  const panelId = `${uid}-panel`;
  const titleId = `${uid}-title`;
  const emailId = `${uid}-email`;
  const levelId = `${uid}-level`;
  const emailErrorId = `${uid}-email-error`;

  // Drops the answer of a load that has been superseded or unmounted.
  const loadToken = useRef(0);
  useEffect(
    () => () => {
      loadToken.current += 1;
    },
    []
  );

  const loadRecipients = useCallback(async () => {
    const token = ++loadToken.current;
    setLoadState("loading");
    setLoadError(null);
    try {
      const result = await listRecipientsAction(itemType, itemId);
      if (token !== loadToken.current) return;
      if (!result.ok) {
        setLoadError(result.message);
        setLoadState("error");
        return;
      }
      setRecipients(result.value);
      setLoadState("ready");
    } catch {
      if (token !== loadToken.current) return;
      setLoadError(GENERIC_ERROR);
      setLoadState("error");
    }
  }, [itemType, itemId]);

  // Opened from the start (for example from a tree row): load right away.
  useEffect(() => {
    if (defaultOpen) void loadRecipients();
    // Only on mount; later loads are triggered by the toggle button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next) {
      setSuccess(null);
      setFormError(null);
      setFieldError(null);
      setRowError(null);
      setConfirmingId(null);
      void loadRecipients();
    }
  }

  async function submit() {
    setSubmitting(true);
    setFieldError(null);
    setFormError(null);
    setSuccess(null);
    try {
      const result = await shareAction({ itemType, itemId, recipientEmail: email, level });
      if (!result.ok) {
        if (result.field === "recipientEmail") setFieldError(result.message);
        else setFormError(result.message);
        return;
      }
      setSuccess(`Shared with ${result.value.email}`);
      setEmail("");
      await loadRecipients();
    } catch {
      setFormError(GENERIC_ERROR);
    } finally {
      setSubmitting(false);
    }
  }

  async function changeLevel(recipient: Recipient, next: string) {
    if (!isAccessLevel(next) || next === recipient.level) return;
    setBusyId(recipient.shareId);
    setRowError(null);
    setSuccess(null);
    try {
      const result = await updateShareLevelAction(recipient.shareId, next);
      if (!result.ok) {
        setRowError(result.message);
        return;
      }
      setRecipients((prev) =>
        prev.map((r) => (r.shareId === recipient.shareId ? { ...r, level: next } : r))
      );
    } catch {
      setRowError(GENERIC_ERROR);
    } finally {
      setBusyId(null);
    }
  }

  async function revoke(recipient: Recipient) {
    setBusyId(recipient.shareId);
    setRowError(null);
    setSuccess(null);
    try {
      const result = await revokeShareAction(recipient.shareId);
      if (!result.ok) {
        setRowError(result.message);
        return;
      }
      setRecipients((prev) => prev.filter((r) => r.shareId !== recipient.shareId));
      setConfirmingId(null);
    } catch {
      setRowError(GENERIC_ERROR);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="inline-block text-left">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={panelId}
        className="btn-ghost px-3 py-1 text-sm"
      >
        Share
      </button>

      {open ? (
        <div
          id={panelId}
          role="group"
          aria-labelledby={titleId}
          className="card mt-2 w-full max-w-md space-y-4 p-4"
        >
          <h2 id={titleId} className="break-words text-base font-semibold text-ink">
            Share “{itemName}”
          </h2>

          <form
            noValidate
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label htmlFor={emailId} className="block text-sm font-semibold text-ink">
              Classmate’s email
            </label>
            <input
              id={emailId}
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              disabled={submitting}
              placeholder="classmate@example.com"
              autoComplete="off"
              className="input-field"
              aria-invalid={fieldError ? true : undefined}
              aria-describedby={fieldError ? emailErrorId : undefined}
            />
            {fieldError ? (
              <p id={emailErrorId} className="text-sm text-rose-600">
                {fieldError}
              </p>
            ) : null}

            <label htmlFor={levelId} className="block text-sm font-semibold text-ink">
              Access
            </label>
            <div className="flex flex-wrap gap-2">
              <select
                id={levelId}
                value={level}
                onChange={(event) => {
                  if (isAccessLevel(event.target.value)) setLevel(event.target.value);
                }}
                disabled={submitting}
                className="input-field w-auto min-w-0 flex-1"
              >
                <LevelOptions />
              </select>
              <button type="submit" disabled={submitting} className="btn-primary px-4 py-2 text-sm">
                {submitting ? "Sharing…" : "Share"}
              </button>
            </div>

            {formError ? (
              <p role="alert" className="text-sm text-rose-600">
                {formError}
              </p>
            ) : null}
            {success ? (
              <p role="status" className="text-sm text-emerald-700">
                {success}
              </p>
            ) : null}
          </form>

          <section aria-label="People with access" className="space-y-2">
            <h3 className="text-sm font-semibold text-ink">People with access</h3>

            {loadState === "loading" ? (
              <p role="status" className="text-sm text-ink-muted">
                Loading…
              </p>
            ) : null}

            {loadState === "error" ? (
              <div role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
                <p>{loadError ?? GENERIC_ERROR}</p>
                <button
                  type="button"
                  onClick={() => void loadRecipients()}
                  className="mt-2 font-semibold underline"
                >
                  Try again
                </button>
              </div>
            ) : null}

            {loadState === "ready" && recipients.length === 0 ? (
              <p className="rounded-xl bg-sky-softer p-3 text-center text-sm text-ink-muted">
                Not shared with anyone yet
              </p>
            ) : null}

            {loadState === "ready" && recipients.length > 0 ? (
              <ul className="space-y-2">
                {recipients.map((recipient) => {
                  const busy = busyId === recipient.shareId;
                  const confirming = confirmingId === recipient.shareId;
                  const selectId = `${uid}-level-${recipient.shareId}`;
                  return (
                    <li
                      key={recipient.shareId}
                      className="space-y-2 rounded-xl bg-sky-softer px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="break-words text-sm font-medium text-ink">
                          {recipient.displayName}
                        </p>
                        <p className="break-all text-xs text-ink-muted">{recipient.email}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <label htmlFor={selectId} className="sr-only">
                          Access for {recipient.email}
                        </label>
                        <select
                          id={selectId}
                          value={recipient.level}
                          onChange={(event) => void changeLevel(recipient, event.target.value)}
                          disabled={busy}
                          className="input-field w-auto py-1 text-sm"
                        >
                          <LevelOptions />
                        </select>

                        {confirming ? (
                          <span className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="text-ink">Remove access?</span>
                            <button
                              type="button"
                              onClick={() => void revoke(recipient)}
                              disabled={busy}
                              className="font-semibold text-rose-700 underline disabled:opacity-50"
                            >
                              {busy ? "Removing…" : "Yes, revoke"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmingId(null)}
                              disabled={busy}
                              className="btn-ghost px-2 py-0.5 text-sm"
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setRowError(null);
                              setConfirmingId(recipient.shareId);
                            }}
                            disabled={busy}
                            aria-label={`Revoke access for ${recipient.email}`}
                            className="btn-ghost px-3 py-1 text-sm"
                          >
                            Revoke
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : null}

            {rowError ? (
              <p role="alert" className="text-sm text-rose-600">
                {rowError}
              </p>
            ) : null}
          </section>
        </div>
      ) : null}
    </div>
  );
}
