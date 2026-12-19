"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useId, useMemo, useState } from "react";
import {
  createItemAction,
  deleteItemAction,
  movePageAction,
  renameItemAction,
  type ActionResult,
} from "@/app/notes/actions";
import { ExportLinks } from "@/components/export/ExportLinks";
import { ImportButton } from "@/components/export/ImportButton";
import { ShareDialog } from "@/components/sharing/ShareDialog";
import {
  listSectionTargets,
  pageIdsUnder,
  type ItemKind,
  type NotebookTree as Tree,
} from "@/lib/services/organization/tree";

type Mode =
  | { type: "add"; kind: ItemKind; parentId: string | null }
  | { type: "rename"; kind: ItemKind; id: string }
  | { type: "delete"; kind: ItemKind; id: string }
  | { type: "move"; pageId: string }
  | { type: "share"; id: string }
  | { type: "export"; id: string }
  | null;

const KIND_NAME: Record<ItemKind, string> = {
  notebook: "notebook",
  section: "section",
  page: "page",
};

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

function SmallButton({
  children,
  onClick,
  label,
}: {
  children: React.ReactNode;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="rounded-pill px-2 py-0.5 text-xs text-ink-muted transition-colors hover:bg-white hover:text-ink focus-visible:bg-white"
    >
      {children}
    </button>
  );
}

/** Inline single-field form used for creating and renaming. */
function NameForm({
  initial = "",
  label,
  submitLabel,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  initial?: string;
  label: string;
  submitLabel: string;
  pending: boolean;
  error: string | null;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const inputId = useId();
  const errorId = `${inputId}-error`;

  return (
    <form
      className="space-y-1.5 py-1"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(value);
      }}
    >
      <label htmlFor={inputId} className="sr-only">
        {label}
      </label>
      <input
        id={inputId}
        autoFocus
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
        }}
        placeholder={label}
        className="input-field py-1.5 text-sm"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
      />
      {error ? (
        <p id={errorId} role="alert" className="text-xs text-rose-600">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={pending}
          className="btn-primary px-3 py-1 text-xs"
        >
          {pending ? "Saving…" : submitLabel}
        </button>
        <button type="button" onClick={onCancel} className="btn-ghost px-3 py-1 text-xs">
          Cancel
        </button>
      </div>
    </form>
  );
}

function MoveForm({
  targets,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  targets: { id: string; label: string }[];
  pending: boolean;
  error: string | null;
  onSubmit: (sectionId: string) => void;
  onCancel: () => void;
}) {
  const [target, setTarget] = useState(targets[0]?.id ?? "");
  const selectId = useId();

  if (targets.length === 0) {
    return (
      <div className="space-y-1.5 py-1 text-xs text-ink-muted">
        <p>Create another section first to move this page.</p>
        <button type="button" onClick={onCancel} className="btn-ghost px-3 py-1 text-xs">
          Close
        </button>
      </div>
    );
  }

  return (
    <form
      className="space-y-1.5 py-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (target) onSubmit(target);
      }}
    >
      <label htmlFor={selectId} className="sr-only">
        Move to section
      </label>
      <select
        id={selectId}
        value={target}
        onChange={(event) => setTarget(event.target.value)}
        className="input-field py-1.5 text-sm"
      >
        {targets.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
          </option>
        ))}
      </select>
      {error ? (
        <p role="alert" className="text-xs text-rose-600">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <button type="submit" disabled={pending} className="btn-primary px-3 py-1 text-xs">
          {pending ? "Moving…" : "Move"}
        </button>
        <button type="button" onClick={onCancel} className="btn-ghost px-3 py-1 text-xs">
          Cancel
        </button>
      </div>
    </form>
  );
}

interface RowAction {
  key: string;
  label: string;
  aria: string;
  onClick: () => void;
}

/** One notebook, section or page row, including its rename/delete states. */
function TreeRow({
  kind,
  id,
  label,
  depth,
  href,
  active,
  expanded,
  onToggle,
  actions,
  mode,
  error,
  pending,
  onRename,
  onConfirmDelete,
  onCancel,
  extra,
}: {
  kind: ItemKind;
  id: string;
  label: string;
  depth: 0 | 1 | 2;
  href?: string;
  active?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  actions: RowAction[];
  mode: Mode;
  error: string | null;
  pending: boolean;
  onRename: (name: string) => void;
  onConfirmDelete: () => void;
  onCancel: () => void;
  extra?: React.ReactNode;
}) {
  const indent = depth === 0 ? "" : depth === 1 ? "ml-4" : "ml-8";
  const renaming = mode?.type === "rename" && mode.id === id;
  const deleting = mode?.type === "delete" && mode.id === id;

  if (renaming) {
    return (
      <div className={indent}>
        <NameForm
          initial={label}
          label={`New name for ${KIND_NAME[kind]}`}
          submitLabel="Rename"
          pending={pending}
          error={error}
          onSubmit={onRename}
          onCancel={onCancel}
        />
      </div>
    );
  }

  const consequence =
    kind === "notebook"
      ? "and all its sections and pages"
      : kind === "section"
        ? "and all its pages"
        : "";

  return (
    <div className={indent}>
      <div
        className={`group flex items-center gap-1 rounded-xl px-2 py-1 text-sm ${
          active ? "bg-sky-soft" : "hover:bg-sky-softer"
        }`}
      >
        {onToggle ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-label={`${expanded ? "Collapse" : "Expand"} ${label}`}
            className="w-5 shrink-0 text-ink-muted"
          >
            {expanded ? "▾" : "▸"}
          </button>
        ) : (
          <span className="w-5 shrink-0" aria-hidden="true" />
        )}

        {href ? (
          <Link
            href={href}
            aria-current={active ? "page" : undefined}
            className="min-w-0 flex-1 truncate"
          >
            {label}
          </Link>
        ) : (
          <span className="min-w-0 flex-1 truncate font-semibold">{label}</span>
        )}

        <div className="flex shrink-0 gap-0.5 sm:opacity-0 sm:transition-opacity sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
          {actions.map((action) => (
            <SmallButton key={action.key} label={action.aria} onClick={action.onClick}>
              {action.label}
            </SmallButton>
          ))}
        </div>
      </div>

      {deleting ? (
        <div role="alertdialog" aria-label={`Delete ${label}`} className="ml-5 space-y-1.5 rounded-xl bg-rose-50 p-2 text-xs text-rose-800">
          <p>
            Delete “{label}” {consequence}? This can&apos;t be undone.
          </p>
          {error ? <p role="alert">{error}</p> : null}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={onConfirmDelete}
              className="rounded-pill bg-rose-500 px-3 py-1 font-semibold text-white hover:bg-rose-600 disabled:opacity-50"
            >
              {pending ? "Deleting…" : "Delete"}
            </button>
            <button type="button" onClick={onCancel} className="btn-ghost px-3 py-1 text-xs">
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {extra}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------

export function NotebookTree({ tree }: { tree: Tree }) {
  const pathname = usePathname();
  const router = useRouter();

  const [mode, setMode] = useState<Mode>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());

  const targets = useMemo(() => listSectionTargets(tree), [tree]);

  function open(next: Mode) {
    setError(null);
    setMode(next);
  }
  function cancel() {
    setError(null);
    setMode(null);
  }
  function expand(id: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }
  function toggle(id: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  /** Run a mutation; keep the form open and show the message on failure. */
  async function run(
    action: () => Promise<ActionResult>,
    onDone?: (result: { id?: string }) => void
  ) {
    setPending(true);
    setError(null);
    try {
      const result = await action();
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setMode(null);
      onDone?.(result);
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setPending(false);
    }
  }

  const submitAdd = (kind: ItemKind, parentId: string | null, name: string) =>
    run(
      () => createItemAction(kind, parentId, name),
      (result) => {
        if (parentId) expand(parentId);
        if (kind === "page" && result.id) router.push(`/notes/${result.id}`);
      }
    );

  const submitRename = (kind: ItemKind, id: string, name: string) =>
    run(() => renameItemAction(kind, id, name));

  const confirmDelete = (kind: ItemKind, id: string) =>
    run(
      () => deleteItemAction(kind, id),
      () => {
        const removed = pageIdsUnder(tree, kind, id);
        if (removed.some((pageId) => pathname === `/notes/${pageId}`)) {
          router.push("/notes");
        }
      }
    );

  const submitMove = (pageId: string, sectionId: string) =>
    run(
      () => movePageAction(pageId, sectionId),
      () => expand(sectionId)
    );

  const addingNotebook = mode?.type === "add" && mode.kind === "notebook";

  const common = { mode, error, pending, onCancel: cancel };

  return (
    <nav aria-label="Notebooks" className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-sm font-bold uppercase tracking-wide text-ink-muted">
          My notes
        </h2>
        <button
          type="button"
          onClick={() => open({ type: "add", kind: "notebook", parentId: null })}
          className="btn-ghost px-3 py-1 text-xs"
        >
          + Notebook
        </button>
      </div>

      {addingNotebook ? (
        <NameForm
          label="Notebook name"
          submitLabel="Create"
          pending={pending}
          error={error}
          onSubmit={(name) => submitAdd("notebook", null, name)}
          onCancel={cancel}
        />
      ) : null}

      {tree.length === 0 && !addingNotebook ? (
        <div className="rounded-xl bg-sky-softer p-4 text-center text-sm text-ink-muted">
          <p className="font-semibold text-ink">No notebooks yet</p>
          <p className="mt-1">Create a notebook to start organizing your notes.</p>
          <button
            type="button"
            onClick={() => open({ type: "add", kind: "notebook", parentId: null })}
            className="btn-primary mt-3 px-4 py-1.5 text-sm"
          >
            Create your first notebook
          </button>
        </div>
      ) : null}

      <ul className="space-y-1">
        {tree.map((notebook) => {
          const notebookOpen = !collapsed.has(notebook.id);
          const addingSection =
            mode?.type === "add" && mode.kind === "section" && mode.parentId === notebook.id;
          const sharing = mode?.type === "share" && mode.id === notebook.id;
          const exportingNotebook = mode?.type === "export" && mode.id === notebook.id;

          return (
            <li key={notebook.id}>
              <TreeRow
                {...common}
                kind="notebook"
                id={notebook.id}
                label={notebook.name}
                depth={0}
                expanded={notebookOpen}
                onToggle={() => toggle(notebook.id)}
                actions={[
                  {
                    key: "add",
                    label: "+ Section",
                    aria: `Add a section to ${notebook.name}`,
                    onClick: () => {
                      expand(notebook.id);
                      open({ type: "add", kind: "section", parentId: notebook.id });
                    },
                  },
                  {
                    key: "rename",
                    label: "Rename",
                    aria: `Rename notebook ${notebook.name}`,
                    onClick: () => open({ type: "rename", kind: "notebook", id: notebook.id }),
                  },
                  {
                    key: "share",
                    label: "Share",
                    aria: `Share notebook ${notebook.name}`,
                    onClick: () => open({ type: "share", id: notebook.id }),
                  },
                  {
                    key: "export",
                    label: "Export",
                    aria: `Export notebook ${notebook.name}`,
                    onClick: () => open({ type: "export", id: notebook.id }),
                  },
                  {
                    key: "delete",
                    label: "Delete",
                    aria: `Delete notebook ${notebook.name}`,
                    onClick: () => open({ type: "delete", kind: "notebook", id: notebook.id }),
                  },
                ]}
                onRename={(name) => submitRename("notebook", notebook.id, name)}
                onConfirmDelete={() => confirmDelete("notebook", notebook.id)}
                extra={
                  <>
                    {addingSection ? (
                      <div className="ml-4">
                        <NameForm
                          label="Section name"
                          submitLabel="Create"
                          pending={pending}
                          error={error}
                          onSubmit={(name) => submitAdd("section", notebook.id, name)}
                          onCancel={cancel}
                        />
                      </div>
                    ) : null}
                    {sharing ? (
                      <div className="ml-4 py-1">
                        <ShareDialog
                          itemType="notebook"
                          itemId={notebook.id}
                          itemName={notebook.name}
                          defaultOpen
                        />
                      </div>
                    ) : null}
                    {exportingNotebook ? (
                      <div className="ml-4 py-1">
                        <ExportLinks
                          itemType="notebook"
                          itemId={notebook.id}
                          itemName={notebook.name}
                        />
                      </div>
                    ) : null}
                  </>
                }
              />

              {notebookOpen ? (
                <ul className="space-y-1">
                  {notebook.sections.length === 0 && !addingSection ? (
                    <li className="ml-9 py-1 text-xs text-ink-muted">No sections yet</li>
                  ) : null}

                  {notebook.sections.map((section) => {
                    const sectionOpen = !collapsed.has(section.id);
                    const addingPage =
                      mode?.type === "add" &&
                      mode.kind === "page" &&
                      mode.parentId === section.id;
                    const exportingSection = mode?.type === "export" && mode.id === section.id;

                    return (
                      <li key={section.id}>
                        <TreeRow
                          {...common}
                          kind="section"
                          id={section.id}
                          label={section.name}
                          depth={1}
                          expanded={sectionOpen}
                          onToggle={() => toggle(section.id)}
                          actions={[
                            {
                              key: "add",
                              label: "+ Page",
                              aria: `Add a page to ${section.name}`,
                              onClick: () => {
                                expand(section.id);
                                open({ type: "add", kind: "page", parentId: section.id });
                              },
                            },
                            {
                              key: "export",
                              label: "Export / Import",
                              aria: `Export or import section ${section.name}`,
                              onClick: () => open({ type: "export", id: section.id }),
                            },
                            {
                              key: "rename",
                              label: "Rename",
                              aria: `Rename section ${section.name}`,
                              onClick: () =>
                                open({ type: "rename", kind: "section", id: section.id }),
                            },
                            {
                              key: "delete",
                              label: "Delete",
                              aria: `Delete section ${section.name}`,
                              onClick: () =>
                                open({ type: "delete", kind: "section", id: section.id }),
                            },
                          ]}
                          onRename={(name) => submitRename("section", section.id, name)}
                          onConfirmDelete={() => confirmDelete("section", section.id)}
                          extra={
                            <>
                              {addingPage ? (
                                <div className="ml-4">
                                  <NameForm
                                    label="Page title"
                                    submitLabel="Create"
                                    pending={pending}
                                    error={error}
                                    onSubmit={(title) => submitAdd("page", section.id, title)}
                                    onCancel={cancel}
                                  />
                                </div>
                              ) : null}
                              {exportingSection ? (
                                <div className="ml-4 flex flex-wrap items-center gap-2 py-1">
                                  <ExportLinks
                                    itemType="section"
                                    itemId={section.id}
                                    itemName={section.name}
                                  />
                                  <ImportButton sectionId={section.id} sectionName={section.name} />
                                </div>
                              ) : null}
                            </>
                          }
                        />

                        {sectionOpen ? (
                          <ul className="space-y-0.5">
                            {section.pages.length === 0 && !addingPage ? (
                              <li className="ml-14 py-1 text-xs text-ink-muted">
                                No pages yet
                              </li>
                            ) : null}

                            {section.pages.map((page) => {
                              const href = `/notes/${page.id}`;
                              const moving = mode?.type === "move" && mode.pageId === page.id;
                              const exportingPage = mode?.type === "export" && mode.id === page.id;
                              return (
                                <li key={page.id}>
                                  <TreeRow
                                    {...common}
                                    kind="page"
                                    id={page.id}
                                    label={page.title}
                                    depth={2}
                                    href={href}
                                    active={pathname === href}
                                    actions={[
                                      {
                                        key: "rename",
                                        label: "Rename",
                                        aria: `Rename page ${page.title}`,
                                        onClick: () =>
                                          open({ type: "rename", kind: "page", id: page.id }),
                                      },
                                      {
                                        key: "export",
                                        label: "Export",
                                        aria: `Export page ${page.title}`,
                                        onClick: () => open({ type: "export", id: page.id }),
                                      },
                                      {
                                        key: "move",
                                        label: "Move",
                                        aria: `Move page ${page.title} to another section`,
                                        onClick: () => open({ type: "move", pageId: page.id }),
                                      },
                                      {
                                        key: "delete",
                                        label: "Delete",
                                        aria: `Delete page ${page.title}`,
                                        onClick: () =>
                                          open({ type: "delete", kind: "page", id: page.id }),
                                      },
                                    ]}
                                    onRename={(title) => submitRename("page", page.id, title)}
                                    onConfirmDelete={() => confirmDelete("page", page.id)}
                                    extra={
                                      <>
                                        {moving ? (
                                          <div className="ml-5">
                                            <MoveForm
                                              targets={targets.filter((t) => t.id !== section.id)}
                                              pending={pending}
                                              error={error}
                                              onSubmit={(sectionId) =>
                                                submitMove(page.id, sectionId)
                                              }
                                              onCancel={cancel}
                                            />
                                          </div>
                                        ) : null}
                                        {exportingPage ? (
                                          <div className="ml-5 py-1">
                                            <ExportLinks
                                              itemType="page"
                                              itemId={page.id}
                                              itemName={page.title}
                                            />
                                          </div>
                                        ) : null}
                                      </>
                                    }
                                  />
                                </li>
                              );
                            })}
                          </ul>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
