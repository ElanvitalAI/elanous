import type { DocNode, DocTree } from './doc-tree.js';

/** Kinds a writer explicitly promises to preserve. Unknown kinds are never silently assumed carried. */
export type LossKind = 'notes' | 'merged cells' | 'folded sections' | 'html fragments' | 'diagrams' | 'pictures' | 'footnotes' | 'page breaks' | 'task lists' | 'tables' | 'links';
export type CarryForm = readonly LossKind[];
// Writer owners must supply their own verified capability lists; no writer is implemented here.
export const carries: Readonly<Record<string, CarryForm>> = {};

export function whatIsLost(tree: DocTree, form: string | CarryForm): Partial<Record<LossKind, number>> {
  const supported = new Set(typeof form === 'string' ? carries[form] ?? [] : form);
  const counts: Partial<Record<LossKind, number>> = {};
  const add = (kind: LossKind, n = 1) => { if (n && !supported.has(kind)) counts[kind] = (counts[kind] ?? 0) + n; }; // not-policy: each occurrence counts once
  add('notes', tree.notes.length);
  const visit = (node: DocNode) => {
    if (node.type === 'cell' && (Number(node.colspan) > 1 || Number(node.rowspan) > 1)) add('merged cells'); // not-policy: an unmerged cell spans one row and column
    if (node.type === 'callout' && node.folded) add('folded sections');
    if (node.type === 'htmlFragment') add('html fragments');
    if (node.type === 'diagram') add('diagrams');
    if (node.type === 'picture') add('pictures');
    if (node.type === 'footnote') add('footnotes');
    if (node.type === 'pageBreak') add('page breaks');
    if (node.type === 'listItem' && typeof node.checked === 'boolean') add('task lists');
    if (node.type === 'table') add('tables');
    if (node.type === 'link') add('links');
    node.children?.forEach(visit);
  };
  tree.children.forEach(visit);
  return counts;
}
