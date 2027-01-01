import { judgeEvidenceDemand } from './judge-evidence.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileDeskStore } from '../gate-desk/index.js';
import { deskRoot } from '../gate-desk/paths.js';
import { stageLedgerPath } from '../stage-ledger/index.js';
import { loadRailPolicy, projectRail, readRailRows } from '../stage-ledger/rail.js';
import { previousStage, queueAgeMinutes } from './index.js';
import { QUEUE_STAGES, type StageSlotsPolicy } from './policy.js';
import { readLargeJson } from '../large-json.js';
import { batchTakesFleetSlot } from './occupancy.js';

type Item = Record<string, unknown>;

// Read each source once. An unavailable ledger cannot clear another stage's queue.
export function queueSignals(root: string, now: number, policy: StageSlotsPolicy, prev: unknown) {
  const sources = new Map<string, Item[]>();
  const agents = join(root, 'loop-agents');
  const read = (name: string) => readLargeJson(join(agents, name));
  const judge = judgeEvidenceDemand(root, now);
  let fleetRunning = 0;
  /** jobs of the desk that hold a place now, by kind */ const deskRunning = new Map<string, number>();
  try {
    const ledger = read('fleet-conductor/ledger.json');
    const goals = Object.values<Item>(ledger.goals ?? {});
    sources.set('fleet', goals.filter(g => g.status === 'verified'));
    for (const b of Object.values<Item>(ledger.batches ?? {})) {
      const adopted = b.adopted as { endedAt?: string } | undefined;
      if (b.state === 'placed' && batchTakesFleetSlot({ adopted, unread: b.unread, shipping: b.shipping, splitPending: b.splitPending }) && Array.isArray(b.goals)) fleetRunning += b.goals.length;
    }
  } catch (error) {
    if (existsSync(join(agents, 'fleet-conductor/ledger.json'))) throw new Error(`could not read fleet ledger: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const desk = fileDeskStore(deskRoot(root));
    if (existsSync(join(desk.root, 'jobs'))) {
      const open = desk.open();
      sources.set('desk', open.filter(j => j.status === 'queued' && !j.cancellation).map(j => ({ kind: j.kind, queuedAt: j.queuedAt })));
      for (const j of open) if (j.status === 'running') deskRunning.set(j.kind, (deskRunning.get(j.kind) ?? 0) + 1);
    }
  } catch { /* no desk sample */ }
  try {
    const kinds = loadRailPolicy().policy?.installKinds;
    if (kinds && existsSync(stageLedgerPath(root, 'rail')))
      sources.set('install', projectRail(readRailRows(root)).entries
        .filter(r => r.outcome === 'open' && kinds.includes(r.kind)).map(r => ({ requestedAt: r.requestedAt })));
  } catch { /* no install sample */ }
  return QUEUE_STAGES.flatMap(stage => {
    const p = policy.stages[stage], d = p?.demand;
    if (!p || !d) return [];
    if (d.queue === 'butler') return judge ? [{ stage, at: new Date(now).toISOString(), source: d.queue,
      waiting: judge.queueDepth, waitMinutes: judge.waitMinutes, cap: judge.cap, done: 0 }] : [];
    const queue = sources.get(d.queue);
    if (!queue) return [];
    const at = now;
    if (now - at > p.signalMaxAgeMin * 60_000) return [];
    const waitMinutes = queue.flatMap(item => {
      if ((d.queue === 'fleet' || d.queue === 'desk') && d.jobKind !== '*' && item.kind !== d.jobKind) return [];
      const since = item[d.waitP50];
      return typeof since === 'string' ? queueAgeMinutes(now, since) : [];
    });
    return [{ stage, at: new Date(at).toISOString(), source: d.queue, waiting: waitMinutes.length,
      // A place in use is a place needed: with the waiting jobs alone, twelve more places taken from a line of 28 made the line shorter and so the cap lower (28 → 26, 12-24).
      ...(stage === 'fleet-impl' ? { running: fleetRunning } : d.queue === 'desk' ? { running: d.jobKind === '*' ? [...deskRunning.values()].reduce((a, b) => a + b, 0) : deskRunning.get(d.jobKind) ?? 0 } : {}),
      waitMinutes, cap: previousStage(prev, stage).cap ?? p.start, done: 0 }];
  });
}
