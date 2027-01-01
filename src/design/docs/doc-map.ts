// «펼쳐 보기»: docs/architecture.canvas, the documents of a project side by side in the order a system is thought through.
// A map that is there is only added to: what a person moved or drew stays as it is.
import type { MapAnswer, MapMade, Refs } from './doc-answers.js';
import { createDoc, readDoc, writeDoc } from './doc-files.js';
import { docKind } from './doc-kinds.js';
import { MAP_PATH, readDocPlaces, refsOf } from './doc-refs.js';

export const LANES = [
  ['thinking', '생각'],
  ['requirements', '요구사항'], ['ux', 'UX'], ['frontend', '프런트'], ['backend', '백엔드'], ['data', '데이터'], ['runs', '돌아가는 곳'], ['deploy', '배포'],
  ['other', '그 밖'],
] as const;
export type Lane = (typeof LANES)[number][0];
export type { MapAnswer, MapMade };

/** The fixed names of the set made from one sentence (PROJECT-DOCUMENTS-IN-DESIGN §2). */
export const SET_FILES: Readonly<Record<string, Lane>> = {
  '00-overview.md': 'requirements', '01-requirements.md': 'requirements', '02-ux.md': 'ux', 'ux-flow.excalidraw': 'ux', '03-frontend.md': 'frontend',
  '04-backend.md': 'backend', 'sequence.mmd': 'backend', '05-data.md': 'data', 'data.mmd': 'data', '06-runs.md': 'runs', '06-runs.excalidraw': 'runs',
  '06-cloud.md': 'runs', '06-cloud.excalidraw': 'runs', '07-deploy.md': 'deploy',
};
const UML: readonly (readonly [RegExp, Lane])[] = [
  [/^uml\/activity-/u, 'ux'], [/^uml\/(?:sequence-|component\.)/u, 'backend'], [/^uml\/state-/u, 'data'], [/^uml\/deployment\./u, 'deploy'],
];

export function laneOf(path: string, text: string | undefined): Lane {
  if (docKind(path) === 'board') return 'thinking';
  const inDocs = path.slice('docs/'.length);
  const named = SET_FILES[inDocs] ?? UML.find(([name]) => name.test(inDocs))?.[1];
  if (named) return named;
  const said = /^﻿?<!--\s*elanous:\s*lane=([a-z]+)\s*-->/u.exec(text ?? '')?.[1];
  return LANES.find(([lane]) => lane === said)?.[0] ?? 'other';
}

const WIDE = 360, CARD_WIDE = 320, CARD_HIGH = 240, GAP = 40, HEAD = 60; // not-policy: the shape of the map
const CARDS_MOST = 200; // not-policy: more cards than one look takes in
const LABEL_IDS = 3; // not-policy: an arrow names this many ids, then how many more

type Item = Record<string, unknown> & { id: string };
interface Box { x: number; y: number; width: number; height: number }
const box = (node: Item): Box | null => (['x', 'y', 'width', 'height'].every((key) => Number.isFinite(node[key])) ? node as unknown as Box : null);
const within = (card: Box, lane: Box): boolean => {
  const x = card.x + card.width / 2, y = card.y + card.height / 2;
  return x >= lane.x && x <= lane.x + lane.width && y >= lane.y && y <= lane.y + lane.height;
};

/** The arrows of the set: from the document that defines an id to each that points at it. */
function arrows(refs: Refs): Map<string, { from: string; to: string; ids: string[] }> {
  const out = new Map<string, { from: string; to: string; ids: string[] }>();
  for (const { id, defined, used } of refs.ids) {
    const from = defined[0]?.path;
    if (!from) continue;
    for (const to of new Set(used.map((p) => p.path))) {
      if (to === from) continue;
      const key = `${from}>${to}`, found = out.get(key);
      if (found) found.ids.push(id); else out.set(key, { from, to, ids: [id] });
    }
  }
  return out;
}
const label = (ids: readonly string[]): string => ids.slice(0, LABEL_IDS).join(', ') + (ids.length > LABEL_IDS ? ` +${ids.length - LABEL_IDS}` : '');

export async function mapOf(folder: string): Promise<MapAnswer> {
  const { files, places } = await readDocPlaces(folder);
  const docs = files.filter((file) => file.path.startsWith('docs/') && file.path !== MAP_PATH).slice(0, CARDS_MOST);
  if (docs.length === 0) return { ok: false, reason: 'nothing' };

  const old = await readDoc(folder, MAP_PATH);
  if (!old.ok && old.reason !== 'gone') return { ok: false, reason: old.reason === 'not-a-document' ? 'not-a-canvas' : old.reason };
  let canvas: Record<string, unknown> = {};
  if (old.ok) {
    try { canvas = JSON.parse(old.text!) as Record<string, unknown>; } catch { return { ok: false, reason: 'not-a-canvas' }; }
    if (typeof canvas !== 'object' || canvas === null || Array.isArray(canvas) || [canvas.nodes, canvas.edges].some((list) => list !== undefined && !Array.isArray(list))) return { ok: false, reason: 'not-a-canvas' };
  }
  const nodes = [...(canvas.nodes as Item[] | undefined ?? [])], edges = [...(canvas.edges as Item[] | undefined ?? [])];
  const cardOf = new Map(nodes.filter((n) => n?.type === 'file' && typeof n.file === 'string').map((n) => [n.file as string, n.id]));
  const taken = new Set([...nodes, ...edges].map((item) => item?.id));
  const free = (wanted: string): string => { let id = wanted; for (let n = 2; taken.has(id); n += 1) id = `${wanted}~${n}`; taken.add(id); return id; };

  const missing: { path: string; lane: Lane }[] = [];
  for (const file of docs) {
    if (cardOf.has(file.path)) continue;
    const first = file.kind === 'markdown' ? await readDoc(folder, file.path) : null;
    missing.push({ path: file.path, lane: laneOf(file.path, first?.ok ? first.text : undefined) });
  }
  let cards = 0, drawn = 0, changed = false;
  for (const [lane, name] of LANES) {
    const own = missing.filter((m) => m.lane === lane);
    if (own.length === 0) continue;
    let group = nodes.find((n) => n?.type === 'group' && n.id === `lane-${lane}` && box(n));
    if (!group) {
      // A new lane stands right of everything, so it covers nothing a person laid out; a new map has them in their order.
      const right = Math.max(-GAP, ...nodes.flatMap((n) => { const b = box(n); return b ? [b.x + b.width] : []; }));
      group = { id: free(`lane-${lane}`), type: 'group', label: name, x: right + GAP, y: 0, width: WIDE, height: HEAD };
      nodes.push(group);
    }
    const at = box(group)!;
    for (const { path } of own) {
      const low = Math.max(at.y + HEAD - GAP, ...nodes.flatMap((n) => { const b = n?.type !== 'group' ? box(n) : null; return b && within(b, at) ? [b.y + b.height] : []; }));
      const card = { id: free(`doc:${path}`), type: 'file', file: path, x: at.x + (WIDE - CARD_WIDE) / 2, y: low + GAP, width: CARD_WIDE, height: CARD_HIGH };
      nodes.push(card);
      cardOf.set(path, card.id);
      cards += 1;
      const height = card.y + card.height + GAP / 2 - at.y;
      if (height > at.height) { at.height = height; }
    }
    changed = true;
  }
  for (const { from, to, ids } of arrows(refsOf(places)).values()) {
    const fromNode = cardOf.get(from), toNode = cardOf.get(to);
    if (!fromNode || !toNode) continue;
    const there = edges.find((e) => (e?.fromNode === fromNode && e.toNode === toNode) || (e?.fromNode === toNode && e.toNode === fromNode));
    if (!there) {
      edges.push({ id: free(`ref:${from}>${to}`), fromNode, toNode, toEnd: 'arrow', label: label(ids) });
      drawn += 1;
      changed = true;
    } else if (there.id === `ref:${from}>${to}` && there.label !== label(ids)) {
      there.label = label(ids);
      changed = true;
    }
  }
  const made: MapMade = { ok: true, path: MAP_PATH, cards, arrows: drawn };
  if (!changed) return made;
  const text = `${JSON.stringify({ ...canvas, nodes, edges }, null, 2)}\n`;
  const saved = old.ok ? await writeDoc(folder, MAP_PATH, text, old.version) : await createDoc(folder, MAP_PATH, text);
  return saved.ok ? made : { ok: false, reason: saved.reason };
}
