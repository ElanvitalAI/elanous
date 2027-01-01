import { applyCanvasOps, type CanvasOp } from '../../design/canvas-ops.js';
import { checkDrawing } from '../../design/canvas-check.js';
import type { DesignBoard, DesignLayer } from '../../design/design-model.js';
import type { DesignStore } from '../../design/design-store.js';

/** Coordinates are zero-based, including any header rows. Values are never accepted from the mapper. */
export interface FigureMapping { readonly row: number; readonly column: number; readonly layer: string }
export interface FigureRequest {
  readonly table: readonly (readonly string[])[];
  readonly file: string; readonly sheet: string; readonly run: string;
  readonly boardId: string; readonly frameId: string; readonly at: string;
}
export interface FigureResult {
  readonly filled: readonly { layer: string; cell: string; value: string }[];
  readonly mismatches: readonly string[];
  readonly tooLong: readonly string[];
  readonly notMeasured: readonly string[];
}

function columnName(index: number): string {
  let n = index + 1, out = '';
  while (n > 0) { n--; out = String.fromCharCode(65 + n % 26) + out; n = Math.floor(n / 26); }
  return out;
}
function findLayer(layers: readonly DesignLayer[], id: string): DesignLayer | undefined {
  for (const layer of layers) {
    if (layer.id === id) return layer;
    const child = findLayer(layer.children ?? [], id);
    if (child) return child;
  }
  return undefined;
}
function layerOf(board: DesignBoard, frame: string, layer: string): DesignLayer | undefined {
  return findLayer(board.frames.find(f => f.id === frame)?.layers ?? [], layer);
}

/** The table must already have passed the Windows export check. Mapper output is only addresses. */
export async function figuresIntoDesign(request: FigureRequest, store: DesignStore,
  map: (table: FigureRequest['table'], board: DesignBoard) => Promise<readonly FigureMapping[]>): Promise<FigureResult> {
  const board = store.loadBoard(request.boardId);
  if (!board || !board.frames.some(f => f.id === request.frameId)) throw Error('Existing design frame not found');
  if (!request.file || !request.sheet || !request.run) throw Error('File, sheet and run are required');
  // Keep a private snapshot: neither a mapper nor its returned values may change source cells.
  const table = request.table.map(row => [...row]);
  const mappings = await map(table.map(row => [...row]), structuredClone(board));
  if (!Array.isArray(mappings)) throw Error('Mapper did not return cell addresses');
  const targets = new Set<string>();
  const filled: { layer: string; cell: string; value: string }[] = [];
  const ops: CanvasOp[] = [];
  for (const m of mappings) {
    if (!m || !Number.isSafeInteger(m.row) || !Number.isSafeInteger(m.column) || m.row < 0 || m.column < 0 || typeof m.layer !== 'string') throw Error('Invalid mapping');
    if (targets.has(m.layer)) throw Error(`More than one cell mapped to ${m.layer}`);
    targets.add(m.layer);
    const layer = layerOf(board, request.frameId, m.layer);
    if (!layer || !['text', 'button', 'input'].includes(layer.kind)) throw Error(`No text place ${m.layer}`);
    const value = table[m.row]?.[m.column];
    if (value === undefined || value === '') continue;
    if (typeof value !== 'string') throw Error('Table cell is not text');
    const cell = `${columnName(m.column)}${m.row + 1}`;
    filled.push({ layer: m.layer, cell, value });
    ops.push({ op: 'set-layer', frame: request.frameId, layer: m.layer, text: value },
      { op: 'add-note', frame: request.frameId, layer: m.layer, text: JSON.stringify({ file: request.file, sheet: request.sheet, cell, run: request.run }) });
  }
  if (!ops.length) return { filled, mismatches: [], tooLong: [], notMeasured: [] };
  // Do not silently overwrite a page changed while the mapper was thinking.
  if (JSON.stringify(store.loadBoard(request.boardId)) !== JSON.stringify(board)) throw Error('Design changed while mapping; nothing written');
  const next = applyCanvasOps(board, ops, request.at).board;
  store.applyFlowEvent({ type: 'design.board.flow.requested', mutation: { kind: 'save-board', board: next }, now: request.at });
  const read = store.loadBoard(request.boardId);
  if (!read) throw Error('Saved design could not be read back');
  // Read back both halves of the promise: the value in the layer and the source printed on the page.
  // A successful write is not enough; a later reader must see the same cell provenance too.
  const mismatchLayers = new Set(filled.filter(f => layerOf(read, request.frameId, f.layer)?.text !== f.value).map(f => f.layer));
  for (const f of filled) {
    const expected = { file: request.file, sheet: request.sheet, cell: f.cell, run: request.run };
    const note = [...(read.layerNotes ?? [])].reverse().find(n => n.frameId === request.frameId && n.layerId === f.layer);
    let observed: unknown;
    try { observed = note ? JSON.parse(note.text) : undefined; } catch { observed = undefined; }
    if (JSON.stringify(observed) !== JSON.stringify(expected)) mismatchLayers.add(f.layer);
  }
  const mismatches = [...mismatchLayers];
  const check = checkDrawing(read, request.frameId);
  const tooLong = check.faults.filter(f => f.kind === 'too-long' && filled.some(x => x.layer === f.layer)).map(f => f.layer);
  // checkDrawing reports only a count for unmeasured items, not their identities.
  const notMeasured = check.unmeasured ? [`${check.unmeasured} drawing item(s) not measured; affected places not identified`] : [];
  return { filled, mismatches, tooLong, notMeasured };
}
