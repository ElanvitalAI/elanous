// DOCS-MAP-QUIET — how the lines of a map are drawn. At rest: one thin line between two lanes, above them, instead of one between every two cards.
// With a card chosen: only its own lines, each down a gap between cards to its own track under all cards, and its names on that track, so a name
// never lies on a card or on another name. All places are in the units of the map; `k` is the zoom, so that names keep their size on the screen.
import { anchor, type CanvasEdge, type CanvasNode } from './json-canvas';

export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface RestLine { readonly id: string; readonly d: string; /** Set: stands for every link between two lanes. */ readonly lanes?: number; readonly color?: string; readonly start?: boolean; readonly end?: boolean }
export interface OwnLine { readonly id: string; readonly d: string; readonly color?: string; readonly start: boolean; readonly end: boolean; readonly label?: { readonly text: string; readonly box: Box } }

const NAMES = 3; // not-policy: a line says this many names, then how many more
export const TRACK = 22, LABEL_HIGH = 18, LETTERS = 12; // not-policy: screen pixels of one track, of a name's box and of its letters
const UNDER = 24; // not-policy: room between the lowest card and the first track
const ARC = 24, ARC_MORE = 20; // not-policy: how high the line between neighbouring lanes rises, and how much more for each lane further
const CHANNEL = 30; // not-policy: how far into the gap beside a card a line runs

const isCard = (node: CanvasNode): boolean => node.type !== 'group';
const middle = (node: CanvasNode): { x: number; y: number } => ({ x: node.x + node.width / 2, y: node.y + node.height / 2 });
const laneOf = (node: CanvasNode, lanes: readonly CanvasNode[]): CanvasNode | undefined => {
  const at = middle(node);
  return lanes.find((lane) => at.x >= lane.x && at.x <= lane.x + lane.width && at.y >= lane.y && at.y <= lane.y + lane.height);
};
const bend = (x: number, y: number, side: string, far: number): string => `${x + (side === 'left' ? -far : side === 'right' ? far : 0)} ${y + (side === 'top' ? -far : side === 'bottom' ? far : 0)}`;

/** The lines while no card is chosen, and the room they need above the lanes. */
export function restLines(nodes: readonly CanvasNode[], edges: readonly CanvasEdge[]): { readonly lines: readonly RestLine[]; readonly head: number } {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const lanes = nodes.filter((node) => node.type === 'group' && node.id.startsWith('lane-')).sort((a, b) => a.x - b.x);
  const lines: RestLine[] = [];
  const pairs = new Set<string>();
  let head = 0;
  for (const edge of edges) {
    const from = byId.get(edge.fromNode), to = byId.get(edge.toNode);
    if (!from || !to) continue;
    const left = laneOf(from, lanes), right = laneOf(to, lanes);
    if (left && right) {
      if (left === right) continue;
      const [a, b] = lanes.indexOf(left) < lanes.indexOf(right) ? [left, right] : [right, left];
      const key = `${a.id}>${b.id}`;
      if (pairs.has(key)) continue;
      pairs.add(key);
      const far = lanes.indexOf(b) - lanes.indexOf(a), depth = ARC + ARC_MORE * (far - 1);
      const x1 = a.x + a.width / 2 + Math.min(a.width / 2 - 16, 20 * far), x2 = b.x + b.width / 2 - Math.min(b.width / 2 - 16, 20 * far);
      const over = Math.min(a.y, b.y) - depth;
      lines.push({ id: key, lanes: far, d: `M ${x1} ${a.y} C ${x1} ${over}, ${x2} ${over}, ${x2} ${b.y}` });
      head = Math.max(head, depth);
      continue;
    }
    const a = anchor(from, edge.fromSide, to), b = anchor(to, edge.toSide, from);
    const far = Math.max(40, Math.hypot(b.x - a.x, b.y - a.y) / 3); // not-policy: how round an arrow is
    lines.push({ id: edge.id, d: `M ${a.x} ${a.y} C ${bend(a.x, a.y, a.side, far)}, ${bend(b.x, b.y, b.side, far)}, ${b.x} ${b.y}`, ...(edge.color ? { color: edge.color } : {}), start: edge.fromEnd === 'arrow', end: edge.toEnd !== 'none' });
  }
  return { lines, head };
}

/** At most three names, then how many more: «REQ-1, REQ-2, REQ-3 +18». */
export function shortLabel(label: string): string {
  const more = /\s\+(\d+)$/u.exec(label);
  const names = (more ? label.slice(0, more.index) : label).split(/\s*,\s*/u).filter(Boolean);
  const rest = names.length - Math.min(NAMES, names.length) + Number(more?.[1] ?? 0);
  return `${names.slice(0, NAMES).join(', ')}${rest ? ` +${rest}` : ''}`;
}
const wide = (text: string): number => [...text].reduce((sum, letter) => sum + (letter.codePointAt(0)! > 0x2e7f ? LETTERS : LETTERS * 0.66), 12);

export const linksOf = (edges: readonly CanvasEdge[], id: string): readonly CanvasEdge[] => edges.filter((edge) => edge.fromNode === id || edge.toNode === id);

/** The chosen card's own lines, each on a track of its own under the cards it passes. `seen` = what of the map is on the screen, left to right:
 *  a name is kept inside it. */
export function ownLines(nodes: readonly CanvasNode[], edges: readonly CanvasEdge[], id: string, k: number, seen?: { readonly left: number; readonly right: number }): readonly OwnLine[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  if (!byId.has(id)) return [];
  const cards = nodes.filter(isCard);
  const ways = linksOf(edges, id).flatMap((edge, index) => {
    const from = byId.get(edge.fromNode), to = byId.get(edge.toNode);
    if (!from || !to || from === to) return [];
    const step = (index % 4) * 5, dx = middle(to).x - middle(from).x, column = Math.abs(dx) < Math.min(from.width, to.width) / 2;
    const fromRight = !column && dx > 0, toRight = !column && dx < 0;
    const x1 = fromRight ? from.x + from.width : from.x, x2 = toRight ? to.x + to.width : to.x;
    const c1 = x1 + (fromRight ? 1 : -1) * (CHANNEL + step), c2 = x2 + (toRight ? 1 : -1) * (CHANNEL + step);
    const text = edge.label ? shortLabel(edge.label) : '', width = wide(text) / k;
    let x = (c1 + c2) / 2 - width / 2;
    if (seen && seen.right - seen.left > width + 16 / k) x = Math.min(Math.max(x, seen.left + 8 / k), seen.right - width - 8 / k);
    // The lowest card anywhere over the track or its name.
    const left = Math.min(c1, c2, text ? x : c1), right = Math.max(c1, c2, text ? x + width : c1);
    const under = Math.max(...cards.filter((card) => card.x < right && card.x + card.width > left).map((card) => card.y + card.height), from.y + from.height, to.y + to.height);
    return [{ edge, from, to, x1, x2, c1, c2, text, x, width, under }];
  }).sort((a, b) => a.under - b.under);
  let y = -Infinity;
  return ways.map(({ edge, from, to, x1, x2, c1, c2, text, x, width, under }) => {
    y = Math.max(under + UNDER, y) + TRACK / k;
    return { id: edge.id, d: `M ${x1} ${middle(from).y} H ${c1} V ${y} H ${c2} V ${middle(to).y} H ${x2}`, ...(edge.color ? { color: edge.color } : {}),
      start: edge.fromEnd === 'arrow', end: edge.toEnd !== 'none', ...(text ? { label: { text, box: { x, y: y - (LABEL_HIGH + 2) / k, width, height: LABEL_HIGH / k } } } : {}) };
  });
}
