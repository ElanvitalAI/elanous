import assert from 'node:assert/strict';
import { join } from 'node:path';
import { actsPath, readActs } from '../../../kit/elan-organ/act-doors.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { createBody, liveDeps, type RedGate, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RUN-DOCTOR-SUPER-ELAN',
  title: 'Repair a stalled gate and route incomplete input safely',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.parse('2026-12-20T15:00:00Z');
    const card = loadCard('run-doctor');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const store = fileDeskStore(join(root, 'desk'), () => now);
    const kinds = loadJobKinds();
    const host = DEFAULT_HOSTS.find(h => h.roles.includes('gate'))!.host;
    const reds: RedGate[] = [
      { id: 'complete', at: now - 60_000, pr: 101, head: 'a'.repeat(40), host, mode: 'light', focused: [], stage: 'changed-tsc', exit: 124, failure: null },
      { id: 'incomplete', at: now - 59_000, pr: 102, head: 'b'.repeat(40), host, mode: 'light', focused: [], stage: 'changed-tsc', exit: 124, failure: null },
    ];
    const mail: string[] = [];
    const post = (_key: string, to: string) => { mail.push(to); return 1; };
    const live = liveDeps(root);
    const repairs: string[] = [];
    const deps: RunDoctorDeps = {
      openRepair: (_line, r) => { repairs.push(`${r.kind} ${r.ref}`); },
      desk: () => ({ store, kinds, prs: [
        { number: 101, headRefOid: 'a'.repeat(40), files: [{ path: 'src/work.ts' }] },
        { number: 102, headRefOid: 'b'.repeat(40), files: [] },
      ] }),
      redGates: () => reds, greens: () => new Map(), failedRuns: () => [], hosts: () => [host], inflight: () => false,
      diagnoses: live.diagnoses, writeDiagnosis: live.writeDiagnosis, recordRunVisit: live.recordRunVisit,
      retries: live.retries, recordRetry: live.recordRetry, retry: () => assert.fail('Direct retry bypassed the desk'),
      handStall: { post, policy: readHandStallPolicy, views: async () => [], record() {}, approve: async () => assert.fail(), recheck: async () => assert.fail() },
    };
    const result = await tickAgent(card, createBody({ card, stateRoot: root }, deps), { memory, post, beat() {}, speak() {}, llm: null }, new Date(now));
    assert.equal(result.error, undefined);
    assert.deepEqual(live.retries().map(r => r.key), ['101-aaaaaaaaaaaa']);
    assert.deepEqual(store.list().map(j => [j.status, j.params.pr, j.params.failed_host]), [['queued', '101', host]]);
    assert.deepEqual([mail, repairs], [[], [`host ${host}`]]); // a server fault goes to the inbox HEAL reads, not to a seat
    assert.deepEqual(readActs(actsPath(root, card.id)).filter(r => r.ok).map(r => [r.door, r.item]).sort(), [
      ['run-escalate', '102-bbbbbbbbbbbb'], ['run-retry-other-host', '101-aaaaaaaaaaaa'],
    ]);
    const again = await tickAgent(card, createBody({ card, stateRoot: root }, deps), { memory, post, beat() {}, speak() {}, llm: null }, new Date(now + 1));
    assert.equal(again.error, undefined);
    assert.deepEqual(store.list().map(j => [j.status, j.params.pr, j.params.failed_host]), [['queued', '101', host]]);
    assert.deepEqual([mail, repairs], [[], [`host ${host}`]]); // a server fault goes to the inbox HEAL reads, not to a seat
    ctx.recorder.event('doctor.repair', { retried: 101, incomplete: 102 });
    return { ok: true };
  },
}];
