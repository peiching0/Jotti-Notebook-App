/**
 * Notebook > section > page tree: types and pure helpers.
 * Safe to import from client components (no server dependencies).
 */

export type ItemKind = "notebook" | "section" | "page";

export const ITEM_KINDS: readonly ItemKind[] = ["notebook", "section", "page"];

export function isItemKind(value: unknown): value is ItemKind {
  return typeof value === "string" && (ITEM_KINDS as readonly string[]).includes(value);
}

export interface PageNode {
  id: string;
  title: string;
}

export interface SectionNode {
  id: string;
  name: string;
  pages: PageNode[];
}

export interface NotebookNode {
  id: string;
  name: string;
  sections: SectionNode[];
}

export type NotebookTree = NotebookNode[];

export interface NotebookRow {
  id: string;
  name: string;
  created_at: string;
}

export interface SectionRow {
  id: string;
  notebook_id: string;
  name: string;
  created_at: string;
}

export interface PageRow {
  id: string;
  section_id: string;
  title: string;
  created_at: string;
}

function byCreatedThenLabel<T extends { created_at: string }>(label: (row: T) => string) {
  return (a: T, b: T) => {
    const byTime = Date.parse(a.created_at) - Date.parse(b.created_at);
    if (byTime !== 0 && !Number.isNaN(byTime)) return byTime;
    return label(a) < label(b) ? -1 : label(a) > label(b) ? 1 : 0;
  };
}

/**
 * Nest flat rows into a tree, oldest first. Rows whose parent is missing
 * (for example a page whose section is not in the input) are dropped.
 */
export function buildTree(
  notebooks: readonly NotebookRow[],
  sections: readonly SectionRow[],
  pages: readonly PageRow[]
): NotebookTree {
  const pagesBySection = new Map<string, PageNode[]>();
  for (const page of [...pages].sort(byCreatedThenLabel((p) => p.title))) {
    const list = pagesBySection.get(page.section_id) ?? [];
    list.push({ id: page.id, title: page.title });
    pagesBySection.set(page.section_id, list);
  }

  const sectionsByNotebook = new Map<string, SectionNode[]>();
  for (const section of [...sections].sort(byCreatedThenLabel((s) => s.name))) {
    const list = sectionsByNotebook.get(section.notebook_id) ?? [];
    list.push({
      id: section.id,
      name: section.name,
      pages: pagesBySection.get(section.id) ?? [],
    });
    sectionsByNotebook.set(section.notebook_id, list);
  }

  return [...notebooks].sort(byCreatedThenLabel((n) => n.name)).map((notebook) => ({
    id: notebook.id,
    name: notebook.name,
    sections: sectionsByNotebook.get(notebook.id) ?? [],
  }));
}

/** Ids of every page that would be removed by deleting the given item. */
export function pageIdsUnder(tree: NotebookTree, kind: ItemKind, id: string): string[] {
  const ids: string[] = [];
  for (const notebook of tree) {
    for (const section of notebook.sections) {
      const included =
        (kind === "notebook" && notebook.id === id) ||
        (kind === "section" && section.id === id);
      for (const page of section.pages) {
        if (included || (kind === "page" && page.id === id)) ids.push(page.id);
      }
    }
  }
  return ids;
}

/** Flat list of sections with a readable path, for "move page" pickers. */
export function listSectionTargets(
  tree: NotebookTree
): { id: string; label: string }[] {
  return tree.flatMap((notebook) =>
    notebook.sections.map((section) => ({
      id: section.id,
      label: `${notebook.name} / ${section.name}`,
    }))
  );
}
