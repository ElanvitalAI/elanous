import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodePlace, readLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { batchFileDoor } from '../../../worker/fleet-file-lanes.js';
import { loadFleetBatchPolicy, runFleetBatch, type BatchGoal, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { world } from './goal-fleet-host-multi-batch-proof.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const FILES = ['src/one.ts', 'src/two.ts', 'src/three.ts'];
const PR = 45880;
const pulls = [{ number: 12, state: 'OPEN', files: [{ path: FILES[0]! }] }];
const repair = (files = FILES): BatchGoal => ({ id: 'repair', goal: 'repair', pr: PR, files });

async function batch(root: string, goals: BatchGoal[], read: () => typeof pulls, gate?: Promise<void>, started?: () => void, starts?: string[]) {
  const seen: string[] = [];
  const policy = loadFleetBatchPolicy();
  const result = await runFleetBatch({ goals, kind: 'subagent', owner: 'sim',
    host: { hostname: 'sim-worker', totalRamMb: 65536, freeRamMb: 65536, cpus: 16 },
    policy: { ...policy, refuseLocalOnHq: false, slotWait: { ...policy.slotWait!, maxMin: 0 } },
    fileDoor: batchFileDoor(root, read),
    fleet: {
      spawn: async ({ goal }: { goal: string }) => { seen.push(goal); started?.(); return { ok: true, workerId: goal, driver: 'sim', selection: null }; },
      collect: async (workerId: string) => { if (gate) await gate; return { workerId, final: true, state: 'done', result: { ok: true, summary: 'done' }, tail: null, cleanup: null }; },
      stop: async () => ({ ok: true, detail: 'stopped' }),
    },
  } as unknown as RunFleetBatchInput);
  return { seen, envelopes: result.envelopes };
}

function placement(ctx: SimWorldScenarioContext, name: string, opts: { held?: string; unread?: boolean; duplicate?: boolean; mixed?: boolean; differentPr?: boolean }) {
  const w = world(ctx, name, { goals: 0, mission: true, cap: 5 });
  const now = w.d.now.toISOString();
  const make = (id: string, kind: string, files: string[]): GoalRow => ({ id, title: id, version: 'sim', kind, world: 'land', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: now, triedHosts: [], goal: `Do ${id}`, files, missionAgent: 'claude' });
  const a = make('LAND-REPAIR-45880', 'land-repair', FILES);
  const b = make(opts.differentPr ? 'ALT-REPAIR-45881' : 'ALT-REPAIR-45880', 'land-repair', ['src/other.ts']);
  const fresh = make('FRESH', 'implement', [FILES[0]!]);
  const active = { ...make('RUNNING', 'implement', opts.held ? [opts.held] : []), status: 'placed' };
  const goals = [a, ...(opts.duplicate ? [b] : []), ...(opts.mixed ? [fresh] : []), ...(opts.held ? [active] : [])];
  writeFileSync(join(w.d.dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: opts.held ? { running: { id: 'running', host: 'other', goals: ['RUNNING'], at: now, state: 'placed', account: null } } : {} }));
  writeFileSync(join(w.d.dir, 'execution.json'), JSON.stringify({ run: w.d.runId, paths: { local: { 'land-repair': 'mission', implement: 'mission' }, spot: {} }, limited: {} }));
  const policy = { ...w.d.policy, board: { ...w.d.policy.board, kinds: [{ ...w.d.policy.board.kinds.find(k => k.prefix === 'LAND-REPAIR-')!, prefix: 'ALT-REPAIR-' }, ...w.d.policy.board.kinds] } };
  const launched: string[] = [];
  const d = { ...w.d, policy, ports: { ...w.d.ports,
    hosts: () => ['hand-big', 'hand-second'],
    openPrs: () => { if (opts.unread) throw Error('PR list unread'); return pulls; },
    prView: () => ({ state: 'OPEN', isDraft: false, head: 'a'.repeat(40), branch: 'fleet/repair', title: 'repair', labels: [] }),
    hqLaneText: () => '',
    missionBrain: () => ({ door: 'native' as const, agent: 'claude' as const, route: null, payer: null, model: null, account: null, pace: null, why: 'scene brain' }),
    launchMission: (_host: string, _id: string, text: string) => { launched.push(text); return { ok: true as const, id: `mission-${launched.length}` }; },
  } };
  const result = nodePlace(d);
  const ledger = readLedger(d);
  return { result, launched, statuses: Object.fromEntries(Object.values(ledger.goals).map(g => [g.id, g.status])) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-REPAIR-WAITS-REAL-BATCH',
  title: 'Repairs wait for running work through real placement and real batch launch',
  async run(ctx) {
    const errors: string[] = [];
    const check = (part: string, claim: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${part}: ${claim}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
    };
    const run = async (part: string, fn: () => Promise<void>) => { try { await fn(); } catch (e) { errors.push(`${part}: expected the case to run, observed ${String(e).replace(/[\r\n]+/g, ' ')}.`); } };
    for (const file of FILES) await run(`C1-${file}`, async () => {
      const root = join(ctx.universeRoot, `held-${FILES.indexOf(file)}`);
      let release!: () => void; const gate = new Promise<void>(r => { release = r; });
      let notify!: () => void; const ready = new Promise<void>(r => { notify = r; });
      const active = batch(root, [{ id: 'active', goal: 'active', files: [file] }], () => [], gate, notify);
      await ready;
      try {
        const held = await batch(root, [repair()], () => pulls);
        check(`C1-${file}`, 'running file blocks the three-file repair', [], held.seen);
        check(`C1-${file}`, 'the repair waits for the running file', 'refused', held.envelopes[0]?.state);
        const p = placement(ctx, `held-${FILES.indexOf(file)}`, { held: file });
        check(`C1-${file}`, 'placement leaves the repair verified', 'verified', p.statuses['LAND-REPAIR-45880']);
        check(`C1-${file}`, 'placement starts no repair', 0, p.launched.length);
      } finally { release(); await active; }
      const free = await batch(root, [repair()], () => pulls);
      check(`C1-${file}`, 'repair starts after running work ends', ['repair'], free.seen);
    });
    await run('E1/U1', async () => {
      const mixed = await batch(join(ctx.universeRoot, 'mixed'), [{ id: 'fresh', goal: 'fresh', files: [FILES[0]!] }, repair()], () => pulls);
      check('E1/U1', 'only the repair starts in the mixed batch', ['repair'], mixed.seen);
      check('E1/U1', 'new work waits for the open PR', 'refused', mixed.envelopes.find(e => e.id === 'fresh')?.state);
      check('E1/U1', 'the repair completes through the batch', 'done', mixed.envelopes.find(e => e.id === 'repair')?.state);
      const p = placement(ctx, 'mixed', { mixed: true });
      check('E1/U1', 'placement starts the repair', 'placed', p.statuses['LAND-REPAIR-45880']);
      check('E1/U1', 'placement leaves new work waiting', 'verified', p.statuses.FRESH);
    });
    await run('C1-duplicate', async () => {
      const p = placement(ctx, 'duplicate', { duplicate: true });
      check('C1-duplicate', 'exactly one repair of the same PR starts in one tick', 1, p.launched.length);
      check('C1-duplicate', 'exactly one repair stays verified', 1, ['LAND-REPAIR-45880', 'ALT-REPAIR-45880'].filter(id => p.statuses[id] === 'verified').length);
      const distinct = placement(ctx, 'distinct-prs', { duplicate: true, differentPr: true });
      check('C1-duplicate', 'two repairs of distinct PRs can start in the same tick', 2, distinct.launched.length);
    });
    await run('E1-unread', async () => {
      const read = (): typeof pulls => { throw Error('unread'); };
      const root = join(ctx.universeRoot, 'unread');
      const free = await batch(root, [repair()], read);
      check('E1-unread', 'a repair starts without the PR list', ['repair'], free.seen);
      const p = placement(ctx, 'unread-free', { unread: true });
      check('E1-unread', 'placement starts the repair without the PR list', 'placed', p.statuses['LAND-REPAIR-45880']);
      let release!: () => void; const gate = new Promise<void>(r => { release = r; });
      let notify!: () => void; const ready = new Promise<void>(r => { notify = r; });
      const active = batch(root, [{ id: 'active', goal: 'active', files: [FILES[0]!] }], () => [], gate, notify);
      await ready;
      try {
        const held = await batch(root, [repair()], read);
        check('E1-unread', 'a running lock still blocks the repair', [], held.seen);
        check('E1-unread', 'the locked repair waits', 'refused', held.envelopes[0]?.state);
        const q = placement(ctx, 'unread-held', { unread: true, held: FILES[0] });
        check('E1-unread', 'placement also waits for the running lock', 'verified', q.statuses['LAND-REPAIR-45880']);
      } finally { release(); await active; }
    });
    ctx.recorder.event('repair-real-batch', { failures: errors });
    return errors.length ? { ok: false, diff: errors.join('\u2028') } : { ok: true };
  },
}];
