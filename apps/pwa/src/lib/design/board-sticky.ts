import { applyDrawingOps } from '../../../../../src/design/docs/excalidraw-ops';
import { read, write, type DocsClient } from './design-docs-client';
import { readDrawing, writeDrawing, type DrawingFile, type Thing } from './excalidraw-file';

export const STICKY_COLOURS = ['#ffec99', '#ffc9c9', '#b2f2bb', '#a5d8ff', '#eebefa', '#e9ecef'] as const;
export function isSticky(one: Thing): boolean {
  const data = one.customData as { elanous?: { kind?: unknown } } | undefined;
  return one.type === 'rectangle' && one.isDeleted !== true && data?.elanous?.kind === 'sticky';
}

async function open(client: DocsClient, path: string): Promise<{ file: DrawingFile; version: string }> {
  const got = await read(client, path);
  if (!got.ok || typeof got.text !== 'string') throw new Error('read');
  const file = readDrawing(got.text);
  if (!file) throw new Error('invalid');
  return { file, version: got.version };
}

async function save(client: DocsClient, path: string, file: DrawingFile, version: string, elements: readonly Thing[]): Promise<void> {
  const before = { elements: file.elements, appState: file.appState, files: file.files };
  const result = await write(client, path, writeDrawing(file, before, { ...before, elements }), version);
  if (!result.ok) throw new Error(result.reason);
}

export async function listStickies(client: DocsClient, path: string): Promise<readonly { id: string; text: string; by: string; colour: string }[]> {
  const { file } = await open(client, path);
  return file.elements.filter(isSticky).map(box => {
    const data = box.customData as { elanous?: { by?: unknown } };
    const text = file.elements.find(one => one.type === 'text' && one.containerId === box.id && one.isDeleted !== true);
    return { id: box.id, text: typeof text?.originalText === 'string' ? text.originalText : '', by: typeof data.elanous?.by === 'string' ? data.elanous.by : '', colour: typeof box.backgroundColor === 'string' ? box.backgroundColor : '' };
  });
}

export function createSticky(elements: readonly Thing[], text: string, by: string, place: { x: number; y: number } | { beside: string } | Record<string, never> = {}): { elements: readonly Thing[]; id: string } {
  if (!text.trim() || !by.trim()) throw new Error('invalid-input');
  const change = applyDrawingOps(elements, [{ op: 'add-box', id: crypto.randomUUID(), label: text, color: 'yellow', ...place }]);
  const id = change.made[0]?.[1];
  if (!id || change.refused.length) throw new Error('could-not-add');
  // The shared drawing operation may limit a label; never save truncated input.
  if (!change.elements.some(one => one.type === 'text' && one.containerId === id && one.originalText === text)) throw new Error('invalid-input');
  return { id, elements: change.elements.map(one => one.id === id ? { ...one, customData: { elanous: { kind: 'sticky', by: by.trim(), at: new Date().toISOString() } } } : one) };
}

export async function addSticky(client: DocsClient, path: string, text: string, by: string): Promise<void> {
  const { file, version } = await open(client, path);
  const change = createSticky(file.elements, text, by);
  await save(client, path, file, version, change.elements);
}

export async function recolourStickies(client: DocsClient, path: string, ids: readonly string[], colour: string): Promise<void> {
  if (!STICKY_COLOURS.some(one => one === colour)) throw new Error('invalid-colour');
  const { file, version } = await open(client, path);
  const chosen = new Set(ids);
  const targets = file.elements.filter(one => chosen.has(one.id) && isSticky(one));
  if (!targets.length || targets.length !== chosen.size) throw new Error('missing-sticky');
  const change = applyDrawingOps(file.elements, targets.map(one => ({ op: 'set' as const, id: one.id, color: colour })));
  if (change.refused.length) throw new Error('could-not-colour');
  await save(client, path, file, version, change.elements);
}
