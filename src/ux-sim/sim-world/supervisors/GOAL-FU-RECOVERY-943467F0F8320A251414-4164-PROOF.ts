// File-lane proof: real conductor placement, isolated ledger and scripted outside ports.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendHotRow } from '../../../kit/feature-overlap/hot-record.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-943467F0F8320A251414-4164-PROOF',
  title: 'File lane diagnostics identify actionable blockers',
  async run(ctx) {
    const now = new Date('2026-12-21T10:47:00Z');
    const policy = loadFleetConductorPolicy();
    for (const kind of ['pr', 'batch', 'reservation', 'unread'] as const) {
      const root = join(ctx.universeRoot, kind), dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const base: GoalRow = { id: 'LAND-REPAIR-45880', title: 'land repair #45880: stale-head', version: 'sim', kind: 'land-repair', world: 'land', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], goal: policy.templates['land-repair']!.split('{{id}}').join('LAND-REPAIR-45880') };
      const held = { ...base, id: 'FEATURE-HELD', kind: 'feature', files: ['src/shared.ts'] };
      const running = { ...held, id: 'RUNNING', status: 'placed', batch: 'prior' };
      const goals = kind === 'batch' ? { [held.id]: held, [base.id]: base, RUNNING: running } : { [held.id]: held, [base.id]: base };
      const batches = kind === 'batch' ? { prior: { id: 'prior', host: 'other', goals: ['RUNNING'], at: now.toISOString(), state: 'placed', account: null } } : {};
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { 'land-repair': 'mission' }, spot: {} }, limited: {} }));
      if (kind === 'reservation') appendHotRow(root, { at: now.toISOString(), kind: 'predict', cell: 'batch:other', pid: process.pid, files: ['src/shared.ts'] });
      const launched: string[] = [];
      const unexpected = () => { throw new Error('unexpected port'); };
      const ports: ConductorPorts = {
        boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
        readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected,
        prView: pr => pr === 45880 ? { state: 'OPEN', isDraft: false, head: 'a'.repeat(40), branch: 'fleet/repair', title: 'repair', labels: [] } : null,
        hqLaneText: () => '', hosts: () => ['fleet-worker'], preemptible: () => false,
        missionAvailable: () => ({ door: 'native', why: 'sim' }), accountPin: () => ({ account: null, why: 'sim' }),
        launch: unexpected, readMission: () => ({ status: 'running', id: 'sim-mission' }),
        launchMission: (_host, _batch, text) => { launched.push(text); return { ok: true, id: 'sim-mission' }; },
        openPrs: () => {
          if (kind === 'unread') throw new Error('PR service offline');
          return kind === 'pr' ? [{ number: 9001, title: 'other work', body: '', state: 'OPEN', updatedAt: now.toISOString(), files: [{ path: 'src/shared.ts' }] }] : [];
        },
      };
      const d = { now, dir, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0 } }, ports, runId: 'sim-run' };
      nodePlace(d);
      const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { kind: string; cell?: string; why?: string; holds?: Array<{ code: string; door?: string; owner?: string }> });
      const hold = events.find(e => e.kind === 'place-tick')?.holds?.find(h => h.code === 'file-lane');
      const action = kind === 'pr' ? 'land or close the named PR' : kind === 'batch' ? 'inspect the named batch until it finishes' : kind === 'reservation' ? 'inspect the overlap reservation owner and release it only after verifying the work has ended' : 'if the PR list is unread, restore access and retry';
      if (!hold?.door?.includes('inspect file-lane-wait events') || !hold.door.includes(action)) return simWorldFailure(`${kind}: emitted file-lane hold must explain inspection and clearing: ${JSON.stringify(hold)}`);
      const wait = events.find(e => e.kind === 'file-lane-wait' && e.cell === 'FEATURE-HELD');
      if (kind === 'reservation' && !wait?.why?.startsWith('src/shared.ts · overlap reservation batch:other')) return simWorldFailure(`reservation: missing actionable file-lane diagnostic for FEATURE-HELD: ${JSON.stringify(wait)}`);
      const expected = kind === 'pr' ? ['src/shared.ts', 'PR #9001'] : kind === 'batch' ? ['src/shared.ts', 'batch prior'] : kind === 'reservation' ? ['src/shared.ts', 'overlap reservation batch:other'] : ['src/shared.ts', 'open PR list could not be read'];
      if (!wait || expected.some(text => !wait.why?.includes(text))) return simWorldFailure(`${kind}: FEATURE-HELD diagnostic expected ${expected.join(' + ')}, got ${JSON.stringify(wait)}`);
      const ledger = readLedger(d);
      if (ledger.goals['FEATURE-HELD']?.status !== 'verified') return simWorldFailure(`${kind}: conflicting goal did not remain verified`);
      if (launched.length !== 1 || ledger.goals['LAND-REPAIR-45880']?.status !== 'placed') return simWorldFailure(`${kind}: unrelated goal did not launch once: ${launched.length}`);
      ctx.recorder.event('file-lane-proof', { blocker: kind, cell: 'FEATURE-HELD', why: wait.why, launched: 1 });
    }
    return { ok: true };
  },
}];
