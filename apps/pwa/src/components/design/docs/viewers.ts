// Which component shows which kind of document: one line per viewer. A kind with no line is shown as plain text.
import { lazy, type ComponentType } from 'react';
import type { DocKind, DocViewProps } from '@/lib/design/design-docs-client';

export type { DocViewProps };
/** `at` = the place `onOpen(path, ref)` named, for a viewer that can go there. */
export type DocViewer = ComponentType<DocViewProps & { readonly at?: string }>;

export const VIEWERS: Partial<Record<DocKind, DocViewer>> = {
  mermaid: lazy(() => import('./MermaidDoc')),
  markdown: lazy(() => import('./MarkdownDoc')),
  excalidraw: lazy(() => import('./ExcalidrawDoc')),
  board: lazy(() => import('./ExcalidrawDoc')),
  word: lazy(() => import('./OfficeDoc')),
  slides: lazy(() => import('./OfficeDoc')),
  hangul: lazy(() => import('./OfficeDoc')),
  pdf: lazy(() => import('./PdfDoc')),
  canvas: lazy(() => import('./JsonCanvasDoc')),
  drawio: lazy(() => import('./DrawioDoc')),
};

export const TextViewer: DocViewer = lazy(() => import('./TextDoc'));

export function viewerFor(kind: DocKind): DocViewer {
  return VIEWERS[kind] ?? TextViewer;
}
