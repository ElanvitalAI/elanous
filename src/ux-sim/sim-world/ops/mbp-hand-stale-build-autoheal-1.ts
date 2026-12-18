import { deepStrictEqual } from 'node:assert/strict';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { readScreenSignatures } from '../../../kit/tab-health/index.js';
import { createBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { recordStaleBuildMainCheck } from '../supervisors/run-doctor-hand-stall.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MBP-HAND-STALE-BUILD-AUTOHEAL-1',
  title: 'Verify the MBP stale-build restart owner on origin/main',
  async run(ctx) {
    const now = Date.UTC(2026, 11, 18, 1, ctx.seed);
    const card = loadCard('run-doctor');
    const actions: string[] = [];
    const calls: string[] = [];
    const working = {
      host: 'mbp', activity: 'working' as const, lastOutputAtMs: now - 60_000,
      status: { state: 'WORKING' as const, since: now - 300_000 },
    };
    const deps: RunDoctorDeps = {
      redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [],
      inflight: () => false, diagnoses: () => [], writeDiagnosis() {}, recordRunVisit() {},
      retries: () => [], retry: () => ({ ok: false, line: 'unused' }), recordRetry() {},
      continueHand: async address => { calls.push('continue ' + address); return { ok: true, line: 'sent' }; },
      handStall: {
        policy: () => readHandStallPolicy(),
        views: async () => [
          { ...working, seat: 'HAND-12', address: 'mbp:w3:p1', screen: 'tests 412 pass\n⟳ 재기동 필요 (새 판 5e1f)\n' },
          { ...working, seat: 'HAND-13', address: 'mbp:w3:p2', screen: 'tests 412 pass\n' },
        ],
        recheck: async () => ({ ok: false, why: 'no approval' }),
        approve: async () => { calls.push('approve'); return { ok: false, line: 'unexpected' }; },
        post: (_, to) => { calls.push('card ' + to); return 1; },
        record: row => { actions.push(`${row.action}:${row.seat}:${row.ok}`); },
      },
      elan: {
        unobserved: async () => [], signatures: () => readScreenSignatures(),
        restart: async (seat, address) => {
          calls.push(`restart ${seat} ${address}`);
          return { ok: true, line: 'same-session restart' };
        },
        release: seat => { calls.push('release ' + seat); return { ok: false, line: 'unexpected' }; },
      },
    };
    await tickAgent(card, createBody({ stateRoot: ctx.universeRoot, card }, deps), {
      memory: fileAgentMemory(ctx.universeRoot, card.id, card.supervisor),
      post: () => 1, beat() {}, speak() {}, llm: null,
    }, new Date(now));
    deepStrictEqual(calls, ['restart HAND-12 mbp:w3:p1']);
    deepStrictEqual(actions, ['restart-hand:HAND-12:true']);

    const records: Readonly<Record<string, unknown>>[] = [];
    recordStaleBuildMainCheck(row => records.push(row));
    deepStrictEqual(records.map(row => [row.owner, row.restartDelegate, row.parentDoneWhen]), [[
      'src/loop-agent/bodies/run-doctor.ts', 'src/loop-agent/v3/tab-health-kind.ts',
      'unverified: install update and MBP rail ledger not observed',
    ]]);
    ctx.recorder.event('stale-build-main-check', {
      cell: ctx.scenarioId, ref: 'origin/main', ...records[0], calls, actions,
      doneWhen: 'Already satisfied on main: SUP-RUN-DOCTOR-HAND-STALL records the stale-build owner and restart.',
    });
    return { ok: true };
  },
}];
