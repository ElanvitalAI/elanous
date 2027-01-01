// Train overlap measurement shared by the detached worker.
import { createHash } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tickTimeoutMs } from '../tick-clock/index.js';
import { syncInventory } from './inventory.js';
import { readJson, writeJsonAtomic } from '../homeostasis/ledger.js';
import { loadTickBudgetPolicy, readTickProgress, runBudgetedTick, writeTickProgress, backPressureLine } from '../loop-tick-budget/index.js';
import type { LiveOverlapOpts } from './live.js';
import type { FeatureNode, OverlapMap, OverlapPolicy } from './index.js';
import type { PrInfo } from '../../land-graph/land-graph.js';

const AGENT_ID = 'train-manager';

// Publish each node before its done fingerprint. Never settle cases from a partial map.
// An interrupted walk leaves sense uncommitted, so the next observation resumes it.
export async function trainOverlapTick(o: LiveOverlapOpts & { complete?: boolean; stateRoot: string; nowMs: number; /** the time of its own process; absent = the budget of a round */ budgetMs?: number },
  report: (line: string) => void, now = Date.now) {
  if (!o.openPrs || (!o.openPrs.length && !o.complete)) { report('Train overlap skipped: empty PR snapshot'); return null; }
  const ids = new Set(o.openPrs.map(p => p.number));
  if (ids.size !== o.openPrs.length || o.openPrs.some(p => !Number.isSafeInteger(p.number) || p.number <= 0 || !p.headRefOid)) {
    report('Train overlap refused: missing or duplicate PR identity');
    return null;
  }
  const start = now();
  const live = require('../../kit/feature-overlap/live.js') as typeof import('../../kit/feature-overlap/live.js');
  const round = loadTickBudgetPolicy(AGENT_ID), policy = { ...round, budgetMs: o.budgetMs ?? round.budgetMs };
  const home = join(o.stateRoot, 'loop-agents', AGENT_ID);
  const file = join(home, 'tick-progress.json');
  const path = (key: string) => join(home, 'overlap-nodes', key + '.json');
  const remainingMs = () => Math.min(tickTimeoutMs(policy.budgetMs), policy.budgetMs - (now() - start));
  const walk = live.prepareOverlapWalk(o, remainingMs);
  const prev = readTickProgress(file);
  const nodes = new Map<string, FeatureNode>();
  let invalid = false;
  const items = walk.cars.map(({ measure, ...facts }) => {
    const key = String(facts.p.number);
    const fingerprint = createHash('sha256').update(JSON.stringify(facts)).digest('hex');
    if (prev?.done[key] === fingerprint) {
      const saved = readJson<{ fingerprint: string; node: FeatureNode }>(path(key));
      // The map's symbol cap can leave ready heads unmeasured. Give them a slot on the next think.
      const needsSymbols = facts.present && facts.stage !== 'pr-opened' && o.gitSnapshot && !saved?.node?.symbols;
      if (!needsSymbols && saved?.fingerprint === fingerprint && saved.node?.id === 'pr:' + key) nodes.set(key, saved.node);
      else { delete prev.done[key]; invalid = true; }
    }
    return { key, fingerprint, measure, rank: facts.stage === 'landing-queue' ? 0 : 1, since: facts.p.createdAt };
  });
  if (prev) {
    const current = new Set(items.map(i => i.key));
    for (const key of Object.keys(prev.done)) if (!current.has(key) && /^\d+$/.test(key)) {
      try { unlinkSync(path(key)); } catch { /* cache already gone */ }
    }
    if (invalid) writeTickProgress(file, prev);
  }
  const result = await runBudgetedTick({ items, file, policy: { ...policy, budgetMs: remainingMs() }, now, tickId: new Date(o.nowMs).toISOString(),
    work({ key, fingerprint, measure }) {
      const node = measure();
      writeJsonAtomic(path(key), { fingerprint, node });
      nodes.set(key, node);
    },
    onError: (item) => report('Train observation failed for PR ' + item.key + ' — retry next tick'),
  });
  report(`Train overlap: dirty ${result.dirty}, completed ${result.processed.length}, deferred ${result.deferred}, heartbeat ${result.progress.heartbeatAt}`);
  const pressure = backPressureLine(AGENT_ID, result);
  if (pressure) report(pressure);
  // Train sense wakes on open/head change and heartbeat. Prefer the measured head, even if metadata lags a push.
  try {
    const inventory = o.openPrs.map(p => {
      const n = nodes.get(String(p.number));
      return n?.head ? { ...p, headRefOid: n.head, files: n.files.map(path => ({ path })) } : p;
    });
    syncInventory(o.stateRoot, inventory, !!o.complete, new Date(o.nowMs));
  } catch (e) { report('Overlap inventory unavailable: ' + String(e)); }
  if (nodes.size !== items.length) return null;
  const map = remainingMs() > 0 ? walk.finish(items.map(i => nodes.get(i.key)!)) : null;
  if (remainingMs() <= 0) {
    report('Train overlap map deferred until next tick');
    return null;
  }
  return map;
}

export type TrainSnapshot = Pick<LiveOverlapOpts, 'gitSnapshot'> & {
  complete?: boolean;
  repo: string | null;
  prs: PrInfo[]; openPrs: NonNullable<LiveOverlapOpts['openPrs']>;
};

/** HOT-FILE-SPLIT-FROM-OVERLAP: the map this tick computed (or why it could not be read) → the heat ledger · split events ·
 *  a row for each hot file, never a cell (kit/feature-overlap/hot-split.ts · receipts in logs.db). Never throws into the tick. */
export function hotSplit(stateRoot: string, policy: OverlapPolicy, map: OverlapMap | Error, version: string | null, nowMs: number): void {
  try {
    const live = require('../../kit/feature-overlap/live.js') as typeof import('../../kit/feature-overlap/live.js');
    const hs = require('../../kit/feature-overlap/hot-split.js') as typeof import('../../kit/feature-overlap/hot-split.js');
    hs.hotSplitTick(live.liveHotSplitIo({ stateRoot, version, map, window: { nowMs, windowDays: policy.hotFileSplit.windowDays } }), policy.hotFileSplit, new Date(nowMs));
  } catch { /* the heat ledger is observation — the pins and the map actions go on */ }
}
