import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { inFederation } from '../../kit/elan-organ/blocked-route.js';
import { orgFilePath } from '../../org/org-map.js';
import { createGraphUnitResolver } from '../../self-implement/graph-unit-resolver.js';
import { parse, stringify } from 'yaml';
import { elanStatusRow, residentElanDefinitions } from '../../kit/elan-resident/status.js';
import type { DesktopElanCard, DesktopElanCardsResponse } from './desktop-elan-cards-contract.js';

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

type CanvasSource = { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[]; apiVersion?: string; terminal?: string[] };
export type CanvasDesktopElanCard = DesktopElanCard & {
  readonly canvas?: string;
  readonly canvasGraphs?: Record<string, CanvasSource>;
  readonly canvasUnits?: Record<string, CanvasSource>;
};

function canvasSource(value: unknown): CanvasSource | null {
  const source = record(value);
  if (!Array.isArray(source.nodes)) return null;
  const fields = (row: unknown, keys: readonly string[]) => {
    const input = record(row);
    return Object.fromEntries(keys.filter(key => typeof input[key] === 'string').map(key => [key, input[key]]));
  };
  return {
    ...(typeof source.apiVersion === 'string' ? { apiVersion: source.apiVersion } : {}),
    ...(Array.isArray(source.terminal) && source.terminal.every(id => typeof id === 'string') ? { terminal: source.terminal } : {}),
    nodes: source.nodes.map(node => {
      const row = record(node);
      const call = typeof row.call === 'string' ? row.call : record(row.call).unit;
      return { ...fields(node, ['node_id', 'id', 'kind', 'type']), ...(typeof call === 'string' ? { call } : {}), ...(Array.isArray(row.depends_on) && row.depends_on.every(id => typeof id === 'string') ? { depends_on: row.depends_on } : {}) };
    }),
    edges: Array.isArray(source.edges) ? source.edges.map(edge => {
      const row = record(edge);
      const map = Object.fromEntries(Object.entries(record(row.map)).filter(([, target]) => typeof target === 'string'));
      const branches = Object.fromEntries(Object.entries(record(row.branches)).flatMap(([key, targets]) =>
        Array.isArray(targets) && targets.every(target => typeof target === 'string') ? [[key, targets]] : []));
      return { ...fields(edge, ['from', 'to', 'join']), ...(Object.keys(map).length ? { map } : {}), ...(Object.keys(branches).length ? { branches } : {}) };
    }) : [],
  };
}

function canvasSources(doc: Record<string, unknown>, agentsDir: string) {
  const graphs: Record<string, CanvasSource> = Object.create(null);
  const units: Record<string, CanvasSource> = Object.create(null);
  const root = realpathSync(dirname(agentsDir));
  const resolveUnit = createGraphUnitResolver();
  for (const item of Array.isArray(doc.supervises) ? doc.supervises : []) {
    const entry = record(item);
    if (typeof entry.graph !== 'string' || typeof entry.file !== 'string' || isAbsolute(entry.file)) continue;
    try {
      const file = realpathSync(resolve(root, entry.file));
      const rel = relative(root, file);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
      const graph = canvasSource(parse(readFileSync(file, 'utf8')));
      if (!graph) continue;
      graphs[entry.graph] = graph;
      for (const node of graph.nodes) {
        const call = typeof node.call === 'string' ? node.call : record(node.call).unit;
        if (typeof call !== 'string' || Object.hasOwn(units, call)) continue;
        try {
          const unit = resolveUnit(call, file);
          const source = unit.source && canvasSource(parse(unit.source));
          if (source) units[call] = {
            ...source,
            nodes: source.nodes.map(node => typeof node.node_id === 'string' || typeof node.id !== 'string' ? node : { ...node, node_id: node.id }),
          };
        } catch { /* unresolved units remain visible as missing in the adapter */ }
      }
    } catch { /* an unavailable declaration remains visible as missing in the adapter */ }
  }
  return { graphs, units };
}

function nextCheck(wake: unknown): DesktopElanCard['nextCheck'] {
  const trigger = record(record(wake).trigger);
  if (!trigger.condition) return trigger.cron ? { kind: 'scheduled', maxWaitMinutes: null } : null;
  const condition = record(trigger.condition);
  const minutes = condition.max_wait_min;
  return {
    kind: 'event',
    maxWaitMinutes: condition.on_max_wait !== 'card' && typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0 ? minutes : null,
  };
}

export function handleDesktopElanCards(req: Request, deps: {
  readonly authorize: (req: Request) => boolean;
  readonly ownerProof?: (req: Request) => boolean;
  readonly federation?: boolean;
  readonly stateRoot: string;
  readonly agentsDir: string;
}): Response {
  const headers = { 'cache-control': 'no-store' };
  if (!deps.authorize(req)) return Response.json({ error: 'unauthorized' }, { status: 401, headers });
  if (req.method !== 'GET') return Response.json({ error: 'method-not-allowed' }, { status: 405, headers });
  let headquarters = false;
  try {
    const owner = deps.ownerProof?.(req) === true;
    const federation = deps.federation ?? inFederation(orgFilePath());
    headquarters = owner && federation;
  } catch {
    headquarters = false;
  }
  try {
    if (!statSync(deps.agentsDir).isDirectory()) throw new Error('Missing Elan definitions');
    const definitions = Array.from(residentElanDefinitions(deps.agentsDir, parse));
    const existing = new Set(definitions.map(({ id }) => id));
    for (const id of readdirSync(deps.agentsDir).filter(name => !name.startsWith('_')).sort()) {
      if (existing.has(id)) continue;
      try {
        const doc = record(parse(readFileSync(join(deps.agentsDir, id, 'agent.yaml'), 'utf8')));
        if (doc.apiVersion === 'elanous/loop-agent@3' && doc.mode === 'resident' && typeof record(doc.identity).id === 'string') definitions.push({ id, doc });
      } catch { /* Ignore unavailable or malformed declarations. */ }
    }
    const cards = definitions.map(({ id, doc }): CanvasDesktopElanCard => {
      const status = elanStatusRow(id, join(deps.stateRoot, 'loop-agents', id), doc.elan);
      const goal = typeof doc.goal === 'string' ? doc.goal.trim() : '';
      const identity = record(doc.identity);
      const graphIds = Array.isArray(doc.supervises) ? doc.supervises.flatMap(row => {
        const graph = record(row).graph;
        return typeof graph === 'string' && graph ? [{ graph }] : [];
      }) : [];
      const canvas = doc.apiVersion === 'elanous/loop-agent@3' && typeof identity.id === 'string'
        ? stringify({ apiVersion: doc.apiVersion, identity: { id: identity.id }, manifest: { name: typeof record(doc.manifest).name === 'string' ? record(doc.manifest).name : identity.id }, supervises: graphIds })
        : undefined;
      const sources = canvas ? canvasSources(doc, deps.agentsDir) : undefined;
      const audience = doc.audience === 'product' ? 'product' as const : 'hq' as const;
      return { id, supervises: goal || null, lastTickAt: status.tickAt, lastAction: status.last, nextCheck: nextCheck(doc.wake), audience, ...(canvas && sources ? { canvas, canvasGraphs: sources.graphs, canvasUnits: sources.units } : {}) };
    });
    // The Agents page uses the default, operator-gated view. Weave's explicitly
    // requested catalog retains its established Advanced-mode entries on a
    // standalone device; audience filtering for that view happens in Weave.
    const catalog = new URL(req.url).searchParams.get('view') === 'catalog';
    const visibleCards = headquarters || catalog ? cards : cards.filter(card => card.audience === 'product');
    return Response.json({ cards: visibleCards } satisfies DesktopElanCardsResponse, { headers });
  } catch {
    return Response.json({ error: 'elan-source-unavailable' }, { status: 503, headers });
  }
}
