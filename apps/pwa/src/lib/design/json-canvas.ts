// JSON Canvas 1.0 (jsoncanvas.org), the form Obsidian reads. The file is kept as it was parsed and only the thing that was changed is set in
// it, so fields of a later version or of another program are written back as they were.
export interface CanvasNode {
  readonly id: string;
  readonly type: string;
  x: number;
  y: number;
  readonly width: number;
  readonly height: number;
  readonly text?: string;
  readonly file?: string;
  readonly subpath?: string;
  readonly url?: string;
  readonly label?: string;
  readonly color?: string;
}
export interface CanvasEdge {
  readonly id: string;
  readonly fromNode: string;
  readonly toNode: string;
  readonly fromSide?: string;
  readonly toSide?: string;
  readonly fromEnd?: string;
  readonly toEnd?: string;
  readonly label?: string;
  readonly color?: string;
}
export interface Canvas {
  /** The whole file. `nodes` and `edges` below are objects that stand in it. */
  readonly raw: Record<string, unknown>;
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNode = (value: unknown): value is CanvasNode => isObject(value) && typeof value.id === 'string' && typeof value.type === 'string'
  && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(value[key]));
const isEdge = (value: unknown): value is CanvasEdge => isObject(value) && typeof value.id === 'string' && typeof value.fromNode === 'string' && typeof value.toNode === 'string';

/** null when the text is not a canvas at all. A node or arrow that cannot be drawn is left in the file and not shown. */
export function readCanvas(text: string): Canvas | null {
  let raw: unknown;
  try { raw = JSON.parse(text.trim() === '' ? '{}' : text); } catch { return null; }
  if (!isObject(raw)) return null;
  const { nodes = [], edges = [] } = raw;
  if (!Array.isArray(nodes) || !Array.isArray(edges)) return null;
  return { raw, nodes: nodes.filter(isNode), edges: edges.filter(isEdge) };
}

export const writeCanvas = (canvas: Canvas): string => `${JSON.stringify(canvas.raw, null, '\t')}\n`;

/** A new file text with one node at another place. */
export function moveNode(canvas: Canvas, id: string, x: number, y: number): string {
  const next = readCanvas(writeCanvas(canvas))!;
  const node = next.nodes.find((one) => one.id === id);
  if (node) { node.x = Math.round(x); node.y = Math.round(y); }
  return writeCanvas(next);
}

export function addNodes(canvas: Canvas, added: readonly CanvasNode[]): string {
  const next = readCanvas(writeCanvas(canvas))!;
  next.raw.nodes = [...(Array.isArray(next.raw.nodes) ? next.raw.nodes as unknown[] : []), ...added];
  return writeCanvas(next);
}

/** The seven places a system is thought through, side by side (PROJECT-DOCUMENTS-IN-DESIGN §2, §4). */
export const LANES: readonly (readonly [string, string])[] = [
  ['lane-requirements', '요구사항'], ['lane-ux', 'UX'], ['lane-frontend', '프런트'], ['lane-backend', '백엔드'],
  ['lane-data', '데이터'], ['lane-runs', '돌아가는 곳'], ['lane-deploy', '배포'],
];
export const LANE_WIDTH = 360; // not-policy: one card of 320 and its margin
export const laneNodes = (): CanvasNode[] => LANES.map(([id, label], index) => ({ id, type: 'group', label, x: index * (LANE_WIDTH + 40), y: 0, width: LANE_WIDTH, height: 900 }));

const isLane = (node: CanvasNode): boolean => node.type === 'group' && node.id.startsWith('lane-');
const inside = (node: CanvasNode, group: CanvasNode): boolean => {
  const x = node.x + node.width / 2, y = node.y + node.height / 2;
  return x >= group.x && x <= group.x + group.width && y >= group.y && y <= group.y + group.height;
};
const LANE_FOOT = 24; // not-policy: room under the lowest card
const LANE_LEAST = 160; // not-policy: an empty lane still shows its name

/** How the map is drawn, not what the file says: a lane is only as high as the lowest card of the map needs. */
export function trimmedLanes(nodes: readonly CanvasNode[]): readonly CanvasNode[] {
  const cards = nodes.filter((node) => node.type !== 'group');
  const bottom = Math.max(0, ...cards.map((node) => node.y + node.height));
  return nodes.map((node) => (isLane(node) ? { ...node, height: Math.min(node.height, Math.max(LANE_LEAST, bottom + LANE_FOOT - node.y)) } : node));
}

/** What the first look is fitted to: the cards and the lanes that have one, so that empty lanes do not make everything small. */
export function lived(nodes: readonly CanvasNode[]): readonly CanvasNode[] {
  const cards = nodes.filter((node) => node.type !== 'group');
  return cards.length ? nodes.filter((node) => !isLane(node) || cards.some((card) => inside(card, node))) : nodes;
}

export interface Point { readonly x: number; readonly y: number; readonly side: string }
/** The middle of a side of a node; without a named side, the side that faces the other node. */
export function anchor(node: CanvasNode, side: string | undefined, other: CanvasNode): Point {
  const dx = other.x + other.width / 2 - (node.x + node.width / 2), dy = other.y + other.height / 2 - (node.y + node.height / 2);
  const chosen = side ?? (Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'bottom' : 'top'));
  return {
    side: chosen,
    x: node.x + (chosen === 'left' ? 0 : chosen === 'right' ? node.width : node.width / 2),
    y: node.y + (chosen === 'top' ? 0 : chosen === 'bottom' ? node.height : node.height / 2),
  };
}

const COLOURS: Readonly<Record<string, string>> = { 1: '#E95047', 2: '#E08A3C', 3: '#C9A227', 4: '#3F9A5B', 5: '#2F9BB0', 6: '#7C5CBF' };
/** A colour of the file (1 to 6, or #rrggbb), or undefined. */
export const canvasColour = (value: string | undefined): string | undefined =>
  value === undefined ? undefined : COLOURS[value] ?? (/^#[0-9a-f]{6}$/iu.test(value) ? value : undefined);
