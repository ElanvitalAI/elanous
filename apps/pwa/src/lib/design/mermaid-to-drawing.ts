// DOCS-MERMAID-TO-EXCALIDRAW — a diagram written as text becomes a drawing that is moved by hand. The text stays as it is; the drawing is a new file.
import { create, type DocsClient } from './design-docs-client';
import { library } from './excalidraw-package';
import { quietSource } from './mermaid-file';

const SHAPES = /^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram|gantt|quadrantChart|timeline|swimlane)/u;
const NAMES_MOST = 99; // not-policy: ends the search for a free name

/** Does this kind become boxes and arrows? Any other kind comes into the drawing as one picture. */
export function becomesShapes(source: string): boolean {
  const body = source.replace(/^\s*---\r?\n[\s\S]*?\r?\n---\s*?\r?\n/u, '').replace(/%%\{[\s\S]*?\}%%/gu, '').split(/\r?\n/u).find((line) => line.trim() && !/^\s*%%/u.test(line));
  return SHAPES.test(body?.trim() ?? '');
}

/** The drawing as the text of a file. Each shape carries the name it has in the mermaid text (`customData.ref`), so that the two can be told to belong together. */
export async function drawingOf(source: string): Promise<string> {
  const [lib, { parseMermaidToExcalidraw }] = await Promise.all([library(), import('@excalidraw/mermaid-to-excalidraw')]);
  const made = await parseMermaidToExcalidraw(quietSource(source));
  const named = made.elements.map(({ link: _outside, ...one }) => (one.id ? { ...one, customData: { ...one.customData, ref: one.id } } : one));
  const elements = lib.convertToExcalidrawElements(named as Parameters<typeof lib.convertToExcalidrawElements>[0]);
  return `${JSON.stringify({ type: 'excalidraw', version: 2, source: 'elanous', elements, appState: { viewBackgroundColor: '#ffffff' }, files: made.files ?? {} }, null, 2)}\n`;
}

/** `docs/순서.mmd` → `docs/순서.excalidraw`, or with a number when that name is taken. The answer is the path of the new file. */
export async function saveDrawingBeside(client: DocsClient, path: string, text: string): Promise<string> {
  const stem = path.replace(/\.[^./]+$/u, '');
  for (let n = 1; n <= NAMES_MOST; n += 1) {
    const name = `${stem}${n === 1 ? '' : `-${n}`}.excalidraw`, done = await create(client, name, text);
    if (done.ok) return name;
    if (done.reason !== 'exists') throw new Error(`the drawing could not be made: ${done.reason}`);
  }
  throw new Error('no free name');
}
