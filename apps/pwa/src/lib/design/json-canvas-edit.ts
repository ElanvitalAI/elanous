// Editing JSON Canvas without projecting away fields that belong to another tool.
// The arrays are deliberately kept in their original order: that order is the z-order.
export type CanvasDocument = Record<string, unknown>;
type ObjectValue = Record<string, unknown>;

const object = (value: unknown): value is ObjectValue => value !== null && typeof value === 'object' && !Array.isArray(value);
const items = (doc: CanvasDocument, key: 'nodes' | 'edges'): unknown[] => Array.isArray(doc[key]) ? doc[key] as unknown[] : [];
const identified = (value: unknown, id: string): value is ObjectValue => object(value) && value.id === id;
const geometry = (value: unknown): value is ObjectValue & { x: number; y: number; width: number; height: number } =>
  object(value) && ['x', 'y', 'width', 'height'].every((key) => typeof value[key] === 'number' && Number.isFinite(value[key]));

/** Move one node; a group carries nodes wholly contained in its original bounds. */
export function moveCanvasNode(doc: CanvasDocument, id: string, x: number, y: number): CanvasDocument {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return doc;
  const nodes = items(doc, 'nodes');
  const target = nodes.find((node) => identified(node, id));
  if (!geometry(target)) return doc;
  const dx = Math.round(x) - target.x, dy = Math.round(y) - target.y;
  if (!dx && !dy) return doc;
  return { ...doc, nodes: nodes.map((node) => {
    if (!geometry(node)) return node;
    const contained = target.type === 'group' && node.x >= target.x && node.y >= target.y
      && node.x + node.width <= target.x + target.width && node.y + node.height <= target.y + target.height;
    return node === target || contained ? { ...node, x: node.x + dx, y: node.y + dy } : node;
  }) };
}

export function resizeCanvasNode(doc: CanvasDocument, id: string, width: number, height: number): CanvasDocument {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return doc;
  const nodes = items(doc, 'nodes');
  const target = nodes.find((node) => identified(node, id));
  if (!target || (target.width === width && target.height === height)) return doc;
  return { ...doc, nodes: nodes.map((node) => node === target ? { ...target, width, height } : node) };
}

/** Add supplied JSON Canvas objects, refusing an id already in the corresponding array. */
export function appendCanvasItem(doc: CanvasDocument, key: 'nodes' | 'edges', item: ObjectValue): CanvasDocument {
  if (typeof item.id !== 'string' || !item.id || items(doc, key).some((one) => identified(one, item.id as string))) return doc;
  return { ...doc, [key]: [...items(doc, key), item] };
}

/** Deleting a node also removes its incident edges; everything else stays in order. */
export function deleteCanvasItem(doc: CanvasDocument, key: 'nodes' | 'edges', id: string): CanvasDocument {
  const original = items(doc, key);
  if (!original.some((one) => identified(one, id))) return doc;
  const next = { ...doc, [key]: original.filter((one) => !identified(one, id)) };
  if (key === 'nodes' && Array.isArray(doc.edges)) {
    next.edges = doc.edges.filter((edge) => !object(edge) || (edge.fromNode !== id && edge.toNode !== id));
  }
  return next;
}

/** One immutable document per completed gesture, not one entry per pointer move. */
export class CanvasHistory {
  private past: CanvasDocument[] = [];
  current: CanvasDocument;
  constructor(current: CanvasDocument) { this.current = current; }
  change(next: CanvasDocument): CanvasDocument {
    if (next !== this.current) { this.past.push(this.current); this.current = next; }
    return this.current;
  }
  undo(): CanvasDocument {
    this.current = this.past.pop() ?? this.current;
    return this.current;
  }
}
