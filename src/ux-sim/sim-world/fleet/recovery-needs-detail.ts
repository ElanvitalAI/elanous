// RECOVERY-NEEDS-DETAIL (0.4.24 · DIRECTOR 12-22): 169 of 214 open recovery goals said only which tab or batch had stopped. The scene
// drives the real inbox sweep and the real place node:
//   ① a record that only names its instance opens no repair and says what is missing · the same record with an error opens one
//   ② a goal already queued for such a record is not launched on either door; the tick names the hold and its owner
//   ③ the record gains its error → the same goal goes out by itself
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodePlace, placeHolds, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const AT = Date.parse('2026-12-22T00:00:00.000Z');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RECOVERY-NEEDS-DETAIL', title: 'A failure record without a cause opens no repair and is not launched until it has one',
  async run(ctx) {
    try {
      const nonce = Math.floor(ctx.random() * 1e9), root = join(ctx.universeRoot, 'intake');
      const tab = { host: null, body: 'seat-tab', state: 'stalled', heartbeatAt: nonce, parent: null, cell: null };
      recordFailure('Body hand-tab: stalled', { kind: 'loop', ref: `tab-${nonce}`, evidence: JSON.stringify(tab) }, root, AT);
      recordFailure('Body hand-tab: stalled', { kind: 'loop', ref: `told-${nonce}`, evidence: JSON.stringify({ ...tab, error: `EPIPE ${nonce}` }) }, root, AT);
      const opened: string[] = [];
      for (let i = 1; i <= 3; i++) await sweepFailures(root, AT + i, { brain: async () => 'P0 medium STRUCTURAL', register: (_v, cell) => { opened.push(cell.id); } });
      const [mute, told] = failures(root) as [ReturnType<typeof failures>[number], ReturnType<typeof failures>[number]];
      ctx.recorder.event('intake', { opened, decision: mute.decision });
      assert.deepEqual([...new Set(opened)], [`FU-RECOVERY-${told.id}`], 'only the record with an error opens a repair');
      assert.match(mute.decision ?? '', /^No failure detail/, 'the record says what its reporter owes');
      assert.equal(mute.closed, undefined, 'the record stays open');

      const goalId = `FU-RECOVERY-${mute.id}`;
      for (const door of ['capsule', 'mission'] as const) {
        const dir = join(root, door, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
        const p = loadFleetConductorPolicy(), sent: string[] = [];
        const goals = Object.fromEntries([goalId, 'SIM-PLAIN-CELL'].map(id => [id, { id, title: id, done: 'done', version: '0.0.7', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '',
          status: 'verified', at: new Date(AT).toISOString(), attempts: 0, triedHosts: [], files: [`docs/${id}.md`], goal: `${id} — implement\n\nTask: x\n\n${contractDocumentBlock(simCellContract(id))}\n` } as unknown as GoalRow]));
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
        writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: door }, spot: {} }, limited: {} }));
        const d = { dir, runId: 'sim', policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...p.yield, capsuleShare: 0, subagentShare: 0 } }, // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
          ports: { hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, host: '', why: 'sim' }),
            prView: () => null, missionAvailable: () => ({ door: 'native', why: 'sim' }), ...liveGoalFactPorts(root), cellBodies: () => new Map(),
            launch: (_h: string, _b: string, rows: readonly { id: string }[]) => { sent.push(...rows.map(g => g.id)); return { ok: true, detail: 'sim' }; },
            launchMission: (_h: string, _b: string, text: string) => { sent.push(text.split(' ')[0]!); return { ok: true, id: `m${sent.length}` }; } } } as unknown as ConductorDeps;
        const tick = (i: number) => nodePlace({ ...d, now: new Date(AT + i * 60_000) });
        const rows = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { kind: string; holds?: ReturnType<typeof placeHolds> });
        tick(1); tick(2);
        assert.deepEqual(sent, ['SIM-PLAIN-CELL'], `${door}: the goal without a cause is not launched`);
        assert.equal(readLedger(d).goals[goalId]!.status, 'verified', `${door}: it waits, no attempt spent`);
        const held = rows().filter(e => e.kind === 'place-tick').at(-1)?.holds?.find(h => h.code === 'no-detail');
        ctx.recorder.event('held', { door, held });
        assert.deepEqual([held?.goals, held?.owner], [1, 'RUN-DOCTOR'], `${door}: the tick names the hold and its owner`);

        appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...mute, evidence: JSON.stringify({ ...tab, error: `EPIPE ${nonce}` }) }) + '\n');
        tick(3); tick(4);
        assert.deepEqual(sent, ['SIM-PLAIN-CELL', goalId], `${door}: it goes out once the record names its error`);
        appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(mute) + '\n');
      }
      // ④ a main repair that names its test only in its own conditions is no longer held · one that names none waits
      const dir = join(root, 'main-red', 'loop-agents', 'fleet-conductor'), sent: string[] = [], p = loadFleetConductorPolicy(); mkdirSync(dir, { recursive: true });
      const conditions = { 'FU-MAIN-NAMED-REST-REMAINING': 'C1: This recorded failure does not come back: src/part.test.ts > a part works (not-measured: no main run)', 'FU-MAIN-MUTE': 'C1: The failure does not come back' };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, pregates: {}, goals: Object.fromEntries(Object.entries(conditions).map(([id, done]) => [id, { id, title: `REMAINING: ${id}`, done, version: '0.0.7', kind: 'main-red',
        external: true, world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified', at: new Date(AT).toISOString(), attempts: 0, triedHosts: [], goal: `${id} — repair\n\nTask: finish it\n\n${contractDocumentBlock(simCellContract(id))}\n` }])) }));
      const d = { dir, runId: 'sim', now: new Date(AT + 60_000), policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...p.yield, explorationShare: 0, subagentShare: 0 } },
        ports: { hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, host: '', why: 'sim' }), mail: () => true,
          prView: () => null, missionAvailable: () => ({ door: 'native', why: 'sim' }), ...liveGoalFactPorts(root), cellBodies: () => new Map(),
          launch: (_h: string, _b: string, rows: readonly { id: string }[]) => { sent.push(...rows.map(g => g.id)); return { ok: true, detail: 'sim' }; },
          launchMission: (_h: string, _b: string, text: string) => { sent.push(text.split(' ')[0]!); return { ok: true, id: `m${sent.length}` }; } } } as unknown as ConductorDeps;
      nodePlace(d); nodePlace({ ...d, now: new Date(AT + 120_000) });
      const { 'FU-MAIN-NAMED-REST-REMAINING': named, 'FU-MAIN-MUTE': mutest } = readLedger(d).goals; ctx.recorder.event('main-red', { sent, mute: mutest!.wait, named: named!.wait, key: named!.repairKey });
      assert.deepEqual([!!named!.repairKey, named!.goal!.includes('Test identifier (data only) "src/part.test.ts"'), named!.wait?.code === 'no-detail', !!mutest!.repairKey, mutest!.wait?.code], [true, true, false, false, 'no-detail']);
      return { ok: true };
    } catch (e) { return { ok: false, diff: e instanceof Error ? e.message : String(e) }; }
  },
}];
