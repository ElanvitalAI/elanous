import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markInterrupted, nodePlace, readLedger, type BatchRow, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

export function missingEnd(root: string, path: 'mission' | 'capsule', answer: 'silent' | 'answered' | 'quiet') {
  const { nodeResumeElsewhere } = require('../../../kit/fleet-conductor/graph-nodes.js') as typeof import('../../../kit/fleet-conductor/graph-nodes.js');
  const { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } = require('../../../worker/spot-checkpoint.js') as typeof import('../../../worker/spot-checkpoint.js');
  const id = 'WORK-MISSING', deadline = Date.parse('2026-12-26T00:01:00Z');
  const r = rig(root, id, h => h === 'spot', {
    drain: h => h === 'spot' ? { host: h, signal: 'interrupt', at: deadline - 60_000, time: new Date(deadline).toISOString() } : null,
    machineEnded: () => false, fetchCheckpoints: () => ({ ok: false, detail: 'timed out' }), cancelMission: () => false,
    readMission: () => answer === 'silent' ? { unreachable: 'timed out' } : { unreachable: 'unknown', answered: true },
    readBatch: () => answer === 'silent' ? { unreachable: 'timed out' } : answer === 'quiet' ? '{}' : null,
    quietBatch: () => false,
  }, loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..'))));
  const d = (ms: number) => r.d(new Date(ms));
  const ledger = readLedger(d(deadline));
  Object.assign(ledger.goals[id]!, { status: 'placed', host: 'spot', batch: 'old' });
  ledger.batches.old = { id: 'old', host: 'spot', state: 'placed', at: new Date(deadline - 120_000).toISOString(), goals: [id], executionPath: path } as BatchRow;
  writeFileSync(join(root, 'ledger.json'), JSON.stringify(ledger));
  const before = nodeResumeElsewhere(d(deadline - 1), 'spot').moved as string[];
  const after = nodeResumeElsewhere(d(deadline + 60_000), 'spot').moved as string[];
  const again = nodeResumeElsewhere(d(deadline + 120_000), 'spot').moved as string[];
  return { before, after, again };
}

export function fullStage(root: string, seed: number, cap = 3, running = 1) {
  const now = new Date('2026-12-26T00:02:00Z');
  const r = rig(root, 'ACTIVE', h => h === 'spot', { implementationCap: () => cap });
  const d = r.d(now), l = readLedger(d), template = l.goals.ACTIVE!;
  const reclaimed = ['RECLAIM-1', 'RECLAIM-2'], ordinary = ['ORDINARY-1', 'ORDINARY-2', 'ORDINARY-3'];
  l.goals.ACTIVE = { ...template, status: 'placed', host: 'busy', batch: 'busy' };
  l.batches.busy = { id: 'busy', host: 'busy', state: 'placed', at: now.toISOString(), goals: ['ACTIVE'], executionPath: 'capsule' } as BatchRow;
  if (running === 2) {
    l.goals.ACTIVE2 = { ...template, id: 'ACTIVE2', status: 'placed', host: 'busy', batch: 'busy2' };
    l.batches.busy2 = { id: 'busy2', host: 'busy', state: 'placed', at: now.toISOString(), goals: ['ACTIVE2'], executionPath: 'capsule' } as BatchRow;
  }
  for (const id of (seed % 2 ? [...reclaimed, ...ordinary] : [...ordinary, ...reclaimed])) l.goals[id] = { ...template, id, title: id, ...(reclaimed.includes(id) ? { takenBack: { host: 'spot', at: '2026-12-26T00:00:00Z' } } : {}) };
  writeFileSync(join(root, 'ledger.json'), JSON.stringify(l));
  r.hosts = ['replacement', 'replacement-two', 'replacement-three'];
  nodePlace(d);
  return r.launches.flatMap(b => b.goals.map(g => g.id));
}

export function unstartableRepair(root: string, seed: number, full: boolean, repeat = false) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  const now = new Date('2026-12-26T00:02:00Z');
  const r = rig(dir, 'ORDINARY', () => false, {
    implementationCap: () => full ? 1 : 5,
    prView: () => ({ state: 'OPEN', isDraft: false, head: 'a'.repeat(40), branch: 'fleet/land-repair-land-repair-99999', title: 'fleet: repair', labels: [] }),
    missionAvailable: () => ({ door: 'none', why: 'no native mission door' }),
    launchMission: () => ({ ok: false, detail: 'no native mission door' }),
    batchHost: hostname => ({ hostname, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: now.toISOString() }),
    resourceRoom: () => ({ cap: 4, left: 4, slots: 4 }),
  });
  const base = r.d(now), d = { ...base, subagentFirst: true, subagentAsked: (id: string) => id === 'ORDINARY', policy: { ...base.policy, yield: { ...base.policy.yield, forcedCapsule: false, explorationShare: 0 } } };
  const l = readLedger(d), ordinary = { ...l.goals.ORDINARY!, verb: 'watch' };
  const repair = { ...ordinary, id: 'LAND-REPAIR-99999', title: 'repair', kind: 'land-repair', takenBack: { host: 'spot', at: '2026-12-26T00:00:00Z' } };
  l.goals = Object.fromEntries((seed === 1 ? [repair, ordinary] : [ordinary, repair]).map(g => [g.id, g]));
  if (full) {
    l.goals.ACTIVE = { ...ordinary, id: 'ACTIVE', status: 'placed', host: 'busy', batch: 'busy' };
    l.batches.busy = { id: 'busy', host: 'busy', state: 'placed', at: now.toISOString(), goals: ['ACTIVE'], executionPath: 'capsule' } as BatchRow;
  }
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule', 'land-repair': 'mission' }, spot: {} }, limited: {} }));
  r.hosts = ['replacement', 'replacement-two'];
  const result = nodePlace(d);
  if (repeat) nodePlace(d);
  return { launches: r.launches.flatMap(b => b.goals.map(g => g.id)), outcome: result.outcome };
}

export async function placing(root: string, seed: number) {
  const dir = join(root, 'loop-agents/fleet-conductor'); mkdirSync(dir, { recursive: true });
  const r = rig(dir, 'WORK-0', h => h === 'spot');
  const now = new Date('2026-12-26T00:02:00Z'), d = r.d(now), l = readLedger(d), template = l.goals['WORK-0']!;
  const ids = Array.from({ length: 4 }, (_, i) => `WORK-${i}`);
  const goals: Record<string, GoalRow> = {};
  for (let i = 0; i < 300; i++) { const id = `LAND-REPAIR-${10000 + i}`; goals[id] = { ...template, id, title: id, kind: 'land-repair', goal: `repair ${id}` }; }
  for (const id of (seed % 2 ? ids : [...ids].reverse())) goals[id] = { ...template, id, title: id, status: 'placed', host: 'spot', batch: 'old', goal: `work ${id}` };
  const old = { id: 'old', host: 'spot', state: 'placed', at: '2026-12-25T23:55:00Z', goals: ids, executionPath: 'capsule' } as BatchRow;
  const ledger: Ledger = { ...l, goals, batches: { old } };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
  markInterrupted(d, ledger, old, ids, ids, { at: +now - 60_000, time: now.toISOString() }, { hosts: {}, goals: {} });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
  r.hosts = [];
  nodePlace(d);
  const waiting = readLedger(d);
  r.hosts = ['replacement'];
  nodePlace({ ...d, now: new Date(+now + 1000), runId: 'next' });
  return { ids, waiting: ids.map(id => waiting.goals[id]?.wait), launches: r.launches.map(b => b.goals.map(g => g.id)), rows: readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x)) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RECLAIMED-WORK-IS-PLACED-FIRST', title: 'Reclaimed work leads the next placing round',
  async run(ctx) {
    const result = await placing(ctx.universeRoot, ctx.seed);
    ctx.recorder.event('reclaimed.placing', result);
    const first = result.launches.flat();
    if (result.ids.some(id => !first.slice(0, 4).includes(id)) || result.waiting.some(w => !w?.why.includes('taken back since'))) return { ok: false, reason: 'reclaimed work did not lead the next round', diff: JSON.stringify(result) };
    for (const full of [false, true]) {
      const observed = unstartableRepair(join(ctx.universeRoot, `unstartable-${full}`), ctx.seed, full);
      ctx.recorder.event('reclaimed.unstartable', { full, ...observed });
      if (JSON.stringify(observed.launches) !== JSON.stringify(full ? [] : ['ORDINARY'])) return { ok: false, reason: 'unstartable reclaimed repair blocked ordinary work or crossed the stage cap', diff: JSON.stringify({ full, ...observed }) };
    }
    const stage = fullStage(join(ctx.universeRoot, 'full-stage'), ctx.seed);
    ctx.recorder.event('reclaimed.full-stage', { launches: stage });
    if (JSON.stringify([...stage].sort()) !== JSON.stringify(['RECLAIM-1', 'RECLAIM-2'])) return { ok: false, reason: 'ordinary work crossed the stage cap', diff: JSON.stringify(stage) };
    for (const path of ['mission', 'capsule'] as const) for (const answer of ['silent', 'answered'] as const) {
      const observed = missingEnd(join(ctx.universeRoot, `${path}-${answer}`), path, answer);
      ctx.recorder.event('reclaimed.deadline', { path, answer, deadline: '2026-12-26T00:01:00.000Z', endRecord: null, moveMinute: 2, ...observed });
      if (observed.before?.length || JSON.stringify(observed.after) !== JSON.stringify(answer === 'silent' ? ['WORK-MISSING'] : []) || observed.again?.length) return { ok: false, reason: 'deadline and silence did not decide the move', diff: JSON.stringify({ path, answer, ...observed }) };
    }
    for (const mode of ['stops', 'gone', 'silent'] as const) {
      const observed = await retry(ctx.universeRoot, mode);
      ctx.recorder.event('reclaimed.handover', { mode, ...observed });
      const waited = mode === 'silent'
        ? JSON.stringify(observed.result.left) === JSON.stringify(['WORK-RETRY-0', 'WORK-RETRY-1', 'WORK-RETRY-2', 'WORK-RETRY-3'])
        : observed.rows.some(row => row.kind === 'handover' && row.exit === 'waits');
      if (observed.asks < 2 || !waited || (observed.launches.length > 0) !== (mode !== 'silent')) return { ok: false, reason: 'handover did not wait and ask again safely', diff: JSON.stringify({ mode, ...observed }) };
    }
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-58272-PROOF', title: 'Reclaimed placement and same-head landing',
  async run(ctx) {
    const placement = await simWorldScenarios[0]!.run(ctx);
    if (!placement.ok) return placement;
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 58272, head: 'b'.repeat(40), receiptHead: 'a'.repeat(40), files: ['src/kit/fleet-conductor/graph-nodes.ts'] });
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size) return { ok: false, diff: `stale receipt: ${stale}` };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 1, fail: 0 };
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.58272', { stale, merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0 ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}, {
  id: 'RECLAIMED-WORK-FIRST-FU', title: 'Reclaimed repair admission waits for an active PR',
  async run(ctx) {
    for (const mode of ['stops', 'gone'] as const) {
      const observed = await urgentTurn(join(ctx.universeRoot, mode), mode);
      ctx.recorder.event('reclaimed.urgent-turn', { mode, ...observed });
      if (observed.running || !observed.ended) return { ok: false, diff: `urgent ${mode}: ${JSON.stringify(observed)}` };
    }
    const priority = mainFirst(join(ctx.universeRoot, 'main-first'), ctx.seed);
    ctx.recorder.event('reclaimed.main-first', priority);
    if (priority.order[0] !== 'MAIN-RED-TEST') return { ok: false, diff: `main-red priority: ${JSON.stringify(priority)}` };
    const placement = activeRepairPlacement(join(ctx.universeRoot, 'active-placement'), ctx.seed);
    ctx.recorder.event('reclaimed.active-placement', placement);
    if (placement.whileActive.includes('LAND-REPAIR-99999') || !placement.afterEnd.includes('LAND-REPAIR-99999')) return { ok: false, diff: `active repair placement: ${JSON.stringify(placement)}` };
    const { repairStage } = await import('../../../kit/fleet-conductor/repair-stage.js');
    const { loadFleetConductorPolicy } = await import('../../../kit/fleet-conductor/graph-nodes.js');
    const at = '2026-12-26T00:00:00.000Z';
    const old = { id: 'LAND-REPAIR-99999', kind: 'land-repair', status: 'verified', at, takenBack: { host: 'spot', at } } as GoalRow;
    const newer = { id: 'ELAN-NEW-PR-99999-REPAIR', kind: 'land-repair', status: 'placed', at } as GoalRow;
    const goals = ctx.seed % 2 ? [old, newer] : [newer, old];
    const ledger = { goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: {} } as unknown as Ledger;
    const admitted = repairStage(ledger, loadFleetConductorPolicy(), Date.parse(at), ctx.universeRoot).admit([old]).map(g => g.id);
    ctx.recorder.event('reclaimed.repair-admission', { admitted });
    return admitted.length === 0 ? { ok: true } : { ok: false, diff: `active PR admitted: ${admitted.join(',')}` };
  },
}];

export async function retry(root: string, mode: 'stops' | 'gone' | 'silent') {
  const { moveServer } = await import('../../../kit/fleet-conductor/spot-move.js');
  const { loadSpotCheckpointPolicy, spotCheckpointPolicyPath, STOPPED } = await import('../../../worker/spot-checkpoint.js');
  const { writeCheckpointState } = await import('../../../kit/fleet-conductor/graph-nodes.js');
  const dir = join(root, mode); mkdirSync(dir, { recursive: true });
  const start = Date.now(), id = 'WORK-RETRY-0', ids = Array.from({ length: 4 }, (_, i) => `WORK-RETRY-${i}`), base = 'a'.repeat(40), head = 'b'.repeat(40);
  let asks = 0, gone = false;
  const notice = { noticeAt: new Date(start - 1000).toISOString(), goneBy: new Date(start + 700).toISOString() };
  const r = rig(dir, id, h => h === 'spot', {
    clock: Date.now,
    drain: h => h === 'spot' ? { host: h, signal: 'interrupt', at: start - 1000, time: notice.goneBy } : null,
    goingAway: h => h === 'spot', machineEnded: () => gone,
    fetchCheckpoints: () => ({ ok: false, detail: 'silent' }),
    seedResume: () => ({ ok: true, ref: 'saved' }),
    stopAndSave: async () => { asks++; if (mode === 'gone' && asks >= 2) gone = true; return { refs: ids.map(goal => ({ goal, base, head, reason: mode === 'stops' && asks >= 2 ? STOPPED : 'copy' })) };  },
  }, loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..'))));
  r.hosts = ['spot', 'replacement'];
  const d = () => ({ ...r.d(new Date()), runId: 'retry' });
  const l = readLedger(d()); const template = l.goals[id]!; for (const goal of ids) l.goals[goal] = { ...template, id: goal, title: goal, status: 'placed', host: 'spot', batch: 'old' };
  l.batches.old = { id: 'old', host: 'spot', state: 'placed', at: new Date(start - 60_000).toISOString(), goals: ids, executionPath: 'capsule' } as BatchRow;
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
  writeCheckpointState(d(), { hosts: {}, goals: {} });
  const p = { ...d().policy.move!, retrySec: 0.05, afterSec: 0.1, turnSec: 0.1 };
  const result = await moveServer(d, p, 'spot', notice);
  const rows = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x));
  return { asks, result, launches: r.launches.map(b => b.goals.map(g => g.id)), rows };
}

function mainFirst(dir: string, seed: number) {
  const at = new Date('2026-12-26T00:02:00Z'), order: string[] = [], red = 'MAIN-RED-TEST', old = 'RECLAIMED-TEST';
  const r = rig(dir, old, h => h === 'spot', {
    launch: (_host, _batch, goals) => { order.push(...goals.map(g => g.id)); return { ok: true, detail: 'sim' }; },
    missionAvailable: () => ({ door: 'native', why: 'sim' }), openRepairs: () => [],
    launchMission: (_host, batch, text) => { order.push(text.includes(red) ? red : old); return { ok: true, id: batch }; },
  }); r.hosts = ['replacement'];
  const d = r.d(at), l = readLedger(d), template = l.goals[old]!;
  const a = { ...template, id: old, status: 'verified', takenBack: { host: 'spot', at: '2026-12-26T00:00:00Z' } } as GoalRow;
  const b = { ...template, id: red, kind: 'main-red', repairKey: 'main:test/example.test.ts', status: 'verified' } as GoalRow;
  l.goals = Object.fromEntries((seed % 2 ? [a, b] : [b, a]).map(g => [g.id, g]));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l)); nodePlace(d);
  return { order };
}

function activeRepairPlacement(dir: string, seed: number) {
  const at = new Date('2026-12-26T00:02:00Z'), old = 'LAND-REPAIR-99999', newer = 'ELAN-NEW-PR-99999-REPAIR';
  const missions: string[] = [];
  const r = rig(dir, old, h => h === 'spot', {
    prView: () => ({ state: 'OPEN', isDraft: false, isCrossRepository: false, head: 'a'.repeat(40), branch: 'fleet/test', base: 'main', title: 'fleet test', labels: [] }),
    hqLaneText: () => '', missionAvailable: () => ({ door: 'native', why: 'sim' }),
    launchMission: (_host, batch, text) => { missions.push(text); return { ok: true, id: batch }; },
  }); r.hosts = ['replacement'];
  const d = { ...r.d(at), subagentAsked: () => true }, l = readLedger(d), template = l.goals[old]!;
  const a = { ...template, id: old, kind: 'land-repair', status: 'verified', takenBack: { host: 'spot', at: '2026-12-26T00:00:00Z' } } as GoalRow;
  const b = { ...template, id: newer, kind: 'land-repair', status: 'placed', host: 'busy', batch: 'busy' } as GoalRow;
  l.goals = Object.fromEntries((seed % 2 ? [a, b] : [b, a]).map(g => [g.id, g]));
  l.batches.busy = { id: 'busy', host: 'busy', state: 'placed', at: at.toISOString(), goals: [newer], executionPath: 'capsule' } as BatchRow;
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
  nodePlace(d);
  const whileActive = [...r.launches.flatMap(x => x.goals.map(g => g.id)), ...missions.map(text => text.includes(old) ? old : '')];
  const later = readLedger(d); later.goals[newer]!.status = 'failed'; later.batches.busy!.state = 'harvested';
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(later));
  nodePlace({ ...d, runId: 'after' });
  return { whileActive, afterEnd: [...r.launches.flatMap(x => x.goals.map(g => g.id)), ...missions.map(text => text.includes(old) ? old : '')] };
}

async function urgentTurn(dir: string, mode: 'stops' | 'gone') {
  const { moveServer } = await import('../../../kit/fleet-conductor/spot-move.js');
  const { tryTurn, endTurn } = await import('../../../kit/fleet-conductor/turn.js');
  const { writeCheckpointState } = await import('../../../kit/fleet-conductor/graph-nodes.js');
  const { loadSpotCheckpointPolicy, spotCheckpointPolicyPath, STOPPED } = await import('../../../worker/spot-checkpoint.js');
  const start = Date.now(), id = 'WORK-TURN', base = 'a'.repeat(40), head = 'b'.repeat(40);
  // source: src/ux-sim/sim-world/supervisors/RECLAIMED-WORK-IS-PLACED-FIRST.ts retry
  const notice = { noticeAt: new Date(start - 1000).toISOString(), goneBy: new Date(start + 300).toISOString() };
  let asks = 0, ended = false, runningTurn = false, endedTurn = false;
  const r = rig(dir, id, h => h === 'spot', {
    clock: Date.now,
    drain: h => h === 'spot' ? { host: h, signal: 'interrupt', at: start - 1000, time: notice.goneBy } : null,
    goingAway: h => h === 'spot', machineEnded: () => mode === 'gone' && ended,
    stopAndSave: async () => { asks++; ended = asks >= 2; return { refs: [{ goal: id, base, head, reason: mode === 'stops' && ended ? STOPPED : 'copy' }] }; },
  }, loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..'))));
  r.hosts = ['spot'];
  const d = () => ({ ...r.d(new Date()), runId: 'mover', waitTurn: async () => {
    const urgent = existsSync(join(dir, 'conductor.urgent'));
    if (ended) endedTurn ||= urgent; else runningTurn ||= urgent;
    // The held ledger turn needs time to reach the mover's bounded retry deadline.
    await Bun.sleep(5);
  } });
  const l = readLedger(d()); Object.assign(l.goals[id]!, { status: 'placed', host: 'spot', batch: 'old' });
  l.batches.old = { id: 'old', host: 'spot', state: 'placed', at: new Date(start - 60_000).toISOString(), goals: [id], executionPath: 'capsule' } as BatchRow;
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l)); writeCheckpointState(d(), { hosts: {}, goals: {} });
  const holder = { ...d(), runId: 'holder' };
  if (!tryTurn(holder)) throw new Error('test could not hold conductor turn');
  // source: src/ux-sim/sim-world/supervisors/RECLAIMED-WORK-IS-PLACED-FIRST.ts retry
  try { await moveServer(d, { ...d().policy.move!, retrySec: 0.02, afterSec: 0.02, turnSec: 0.02 }, 'spot', notice); }
  finally { endTurn(holder); }
  return { running: runningTurn, ended: endedTurn, asks };
}
