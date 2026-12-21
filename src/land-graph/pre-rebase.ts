// RECOVERY · append before returning from land. The repair trigger drains all intervening
// landings together under repair-lane.lock, including overflow from the previous tick.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FeatureNode } from '../kit/feature-overlap/index.js';
import type { RepairRow, Target } from '../kit/smart-merge/repair-lane.js';
import type { RepairRunDeps } from './repair-run.js';
import type { PrInfo } from './land-graph.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { readJsonlTail } from '../kit/work-pull/hand-switch-live.js';

type Arrival = { pr: number; at: string; files: readonly string[]; synthetic?: boolean };
const path = (root: string) => join(root, 'land-graph', 'pre-rebase.jsonl');
export function landedDiff(root: string, arrival: Arrival) {
  if (!arrival.files.length) return;
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  appendFileSync(path(root), JSON.stringify(arrival) + '\n');
}

export type PreRebase = { source: number; landedAt: string; file: string; through?: string };
export type OverlapNode = Pick<FeatureNode, 'pr' | 'head' | 'stage' | 'files'>;
export function preRebasePlan(root: string, open: PrInfo[], repairs: RepairRow[], since: number,
  synthetic = false, overlap?: () => readonly OverlapNode[]) {
  const pending = new Map<number, PreRebase>();
  const groups = new Map<number, PrInfo[]>();
  const arrivals = (readJsonlTail(path(root)) as Arrival[]).filter(a =>
    !!a.synthetic === synthetic && Date.parse(a.at) >= since && Array.isArray(a.files));
  if (!arrivals.length) return { pending, groups, cap: 0 };
  let cap: number;
  try { cap = opsNumber('land-train.yaml#pre_rebase.per_tick_max', root); }
  catch (e) {
    console.warn('Pre-rebase cap unavailable, retaining arrivals for retry', e);
    return { pending, groups, cap: 0 };
  }
  const landed = new Set(arrivals.map(a => a.pr));
  const settled = new Map<number, number>();
  for (const r of repairs) if (r.result === 'repaired' || r.result === 'up-to-date')
    settled.set(r.pr, Math.max(settled.get(r.pr) ?? 0, Date.parse(r.preRebase?.through ?? r.at)));
  let snapshot: readonly OverlapNode[] = [];
  try { snapshot = overlap?.() ?? []; }
  catch (e) { console.warn('Overlap map unavailable, using open PR files', e); }
  const nodes = new Map(snapshot.map(n => [n.pr, n]));
  const index = new Map<string, PrInfo[]>();
  for (const p of open) {
    if (landed.has(p.number) || p.crossRepo || p.base !== 'main' || p.draft || !p.headRef) continue;
    const n = nodes.get(p.number);
    const files = n?.head === p.head && n.files.length ? n.files : p.files;
    const peer = { ...p, files: [...files] };
    for (const f of files) {
      const peers = index.get(f) ?? [];
      peers.push(peer);
      index.set(f, peers);
    }
  }
  // Oldest outstanding cause owns latency. One merge of current main covers later causes too.
  for (const a of arrivals.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    for (const file of a.files) for (const p of index.get(file) ?? []) {
      if (pending.has(p.number) || (settled.get(p.number) ?? 0) >= Date.parse(a.at)
        || (p.createdAt && Date.parse(p.createdAt) > Date.parse(a.at))) continue;
      pending.set(p.number, { source: a.pr, landedAt: a.at, file });
      const group = groups.get(a.pr) ?? [];
      group.push(p);
      groups.set(a.pr, group);
    }
  }
  // Only disjoint, current, ready deltas can share the train's combined check.
  for (const [source, group] of groups) {
    const paths = group.flatMap(p => p.files);
    if (group.length < 2 || paths.length !== new Set(paths).size || !group.every(p => {
      const n = nodes.get(p.number);
      return p.files.length && n?.head === p.head && n.stage === 'ready';
    })) groups.delete(source);
  }
  return { pending, groups, cap };
}

export function bundleReady(queue: RepairRunDeps['queue'] | null, groups: Map<number, PrInfo[]>, targets: Target[]) {
  if (!groups.size || !queue?.transact) return targets;
  const { loadSmartMergeV2Policy } = require('../kit/smart-merge/v2.js') as typeof import('../kit/smart-merge/v2.js');
  const max = loadSmartMergeV2Policy().maxBundleDeltas;
  const queued = new Set<number>();
  for (const [source, group] of groups) {
    if (group.length > max || !group.every(p => targets.some(t => t.pr === p.number && t.cls === 'mechanical'))) continue;
    queue.transact(before => {
      const existing = group.filter(p => new RegExp('^' + p.number + '\\|', 'm').test(before));
      if (existing.length) {
        for (const p of existing) queued.add(p.number);
        return;
      }
      for (const p of group) queued.add(p.number);
      return before + (before && !before.endsWith('\n') ? '\n' : '') + group.map(p => `${p.number}|pre-rebase bundle after #${source} head=${p.head}`).join('\n') + '\n';
    });
  }
  return targets.filter(t => !queued.has(t.pr));
}
