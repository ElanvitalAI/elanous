// The documents of a project that Elanous Design shows. Pure: the page reads it too.

export const DOC_KINDS = ['markdown', 'excalidraw', 'board', 'mermaid', 'canvas', 'drawio', 'plantuml', 'pdf', 'hangul', 'word', 'slides'] as const;
export type DocKind = (typeof DOC_KINDS)[number];

/** Longest ending first: `.excalidraw.md` is a drawing, not a text; `.board.excalidraw` is a board, not a plain drawing. */
const ENDINGS: readonly (readonly [string, DocKind])[] = [
  ['.board.excalidraw', 'board'],
  ['.excalidraw.md', 'excalidraw'], ['.excalidraw', 'excalidraw'],
  ['.markdown', 'markdown'], ['.md', 'markdown'],
  ['.mermaid', 'mermaid'], ['.mmd', 'mermaid'],
  ['.canvas', 'canvas'],
  ['.drawio', 'drawio'], ['.dio', 'drawio'],
  ['.plantuml', 'plantuml'], ['.puml', 'plantuml'],
  ['.pdf', 'pdf'],
  ['.hwpx', 'hangul'],
  ['.docx', 'word'], ['.pptx', 'slides'],
];

/** The kind of a file by its name, or null when Design does not show it. */
export function docKind(path: string): DocKind | null {
  const name = path.slice(path.lastIndexOf('/') + 1).split('#', 1)[0]!.toLowerCase();
  const matched = ENDINGS.find(([end]) => name.endsWith(end));
  return matched && name.length > matched[0].length ? matched[1] : null;
}

/** A PDF is only looked at. A drawing inside a note (`.excalidraw.md`) keeps words around the drawing, and no viewer keeps those yet. */
export function docEditable(path: string): boolean {
  const kind = docKind(path);
  return kind !== null && kind !== 'pdf' && kind !== 'hangul' && kind !== 'word' && kind !== 'slides' && !path.toLowerCase().endsWith('.excalidraw.md');
}

const PICTURES = new Map([['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['webp', 'image/webp'], ['gif', 'image/gif']]);
/** The type of a picture a document may show, by its name, or null. Not SVG: it can carry a program. */
export function docPicture(path: string): string | null {
  return PICTURES.get(/[^/]\.([a-z]+)$/iu.exec(path)?.[1]?.toLowerCase() ?? '') ?? null;
}
