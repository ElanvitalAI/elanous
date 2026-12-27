import assert from 'node:assert/strict';
import { join } from 'node:path';
import { actsPath, readActs } from '../../../kit/elan-organ/act-doors.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { createBody, liveDeps, type RedGate, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import type { LoopExceptionDeps, LoopFault } from '../../../loop-agent/bodies/loop-exceptions.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RUN-DOCTOR-SUPER-ELAN',
  title: 'Repair a stalled gate and route incomplete input safely',
  async run(ctx) {
    try {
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
    let running = true;
    const repairs: string[] = [];
    const deps: RunDoctorDeps = {
      openRepair: (_line, r) => { repairs.push(`${r.kind} ${r.ref}`); },
      desk: () => ({ store, kinds, prs: [
        { number: 101, headRefOid: 'a'.repeat(40), files: [{ path: 'src/work.ts' }] },
        { number: 102, headRefOid: 'b'.repeat(40), files: [] },
      ] }),
      redGates: () => reds, greens: () => new Map(), failedRuns: () => [], hosts: () => [host], inflight: () => running,
      diagnoses: live.diagnoses, writeDiagnosis: live.writeDiagnosis, recordRunVisit: live.recordRunVisit,
      retries: live.retries, recordRetry: live.recordRetry, retry: () => assert.fail('Direct retry bypassed the desk'),
      handStall: { post, policy: readHandStallPolicy, views: async () => [], record() {}, approve: async () => assert.fail(), recheck: async () => assert.fail() },
    };
    const waiting = await tickAgent(card, createBody({ card, stateRoot: root }, deps), { memory, post, beat() {}, speak() {}, llm: null }, new Date(now));
    assert.equal(waiting.error, undefined);
    assert.deepEqual(live.retries(), []);
    assert.deepEqual(store.list(), []);
    running = false;
    const result = await tickAgent(card, createBody({ card, stateRoot: root }, deps), { memory, post, beat() {}, speak() {}, llm: null }, new Date(now + 1));
    assert.equal(result.error, undefined);
    assert.deepEqual(live.retries().map(r => r.key), ['101-aaaaaaaaaaaa']);
    const diagnosis = live.diagnoses().find(row => row.id === 'red:complete');
    assert.equal(diagnosis?.kind, 'infra');
    assert.equal(diagnosis?.cls, `changed-tsc-timeout@${host}`);
    assert.ok(diagnosis?.rx.includes('changed-tsc'));
    assert.deepEqual(store.list().map(j => [j.status, j.params.pr, j.params.failed_host]), [['queued', '101', host]]);
    assert.deepEqual([mail, repairs], [[], [`host ${host}`]]); // a server fault goes to the inbox HEAL reads, not to a seat
    assert.deepEqual(readActs(actsPath(root, card.id)).filter(r => r.ok).map(r => [r.door, r.item]).sort(), [
      ['run-escalate', '102-bbbbbbbbbbbb'], ['run-retry-other-host', '101-aaaaaaaaaaaa'],
    ]);
    const again = await tickAgent(card, createBody({ card, stateRoot: root }, deps), { memory, post, beat() {}, speak() {}, llm: null }, new Date(now + 2));
    assert.equal(again.error, undefined);
    assert.deepEqual(store.list().map(j => [j.status, j.params.pr, j.params.failed_host]), [['queued', '101', host]]);
    assert.deepEqual([mail, repairs], [[], [`host ${host}`]]); // a server fault goes to the inbox HEAL reads, not to a seat
    // The registry is the outside edge: each accepted launch later fails with the same signature.
    const loopRoot = join(root, 'loop');
    const loopLive = liveDeps(loopRoot);
    let status = 'exception';
    let failedAt = now;
    let run = 1;
    const launches: string[] = [];
    const posts: string[] = [];
    const fixtureGraph = 'fixture-loop';
    const fault = (): LoopFault => ({ graphId: fixtureGraph, owner: 'OP', window: 'fixture-window', at: failedAt, attempt: 2, runId: `run-${run}`, error: null, node: 'tick', tail: 'same failure' });
    const loops: LoopExceptionDeps = {
      caseRoot: loopRoot,
      faults: () => ({ total: 1, faults: status === 'exception' ? [fault()] : [], status: { [fixtureGraph]: status } }),
      railAt: () => null,
      retry: (graph, window) => { launches.push(`${graph}@${window}`); status = 'retry-wait'; return { ok: true, line: 're-armed' }; },
      post: (key) => { posts.push(key); return posts.length; },
    };
    const loopStore = fileDeskStore(join(loopRoot, 'desk'), () => now);
    const loopDeps: RunDoctorDeps = { ...deps, redGates: () => [], desk: () => ({ store: loopStore, kinds, prs: [] }),
      diagnoses: loopLive.diagnoses, writeDiagnosis: loopLive.writeDiagnosis, retries: loopLive.retries, recordRetry: loopLive.recordRetry, loops };
    const loopMemory = fileAgentMemory(loopRoot, card.id, card.supervisor);
    const tick = (minutes: number) => tickAgent(card, createBody({ card, stateRoot: loopRoot }, loopDeps),
      { memory: loopMemory, post: () => null, beat() {}, speak() {}, llm: null }, new Date(now + minutes * 60_000));
    const settle = (minutes: number) => { if (status === 'retry-wait') { status = 'exception'; failedAt = now + minutes * 60_000; run++; } };
    await tick(6); settle(7);
    await tick(37); settle(38);
    await tick(68);
    assert.equal(readCases(loopRoot, 'loop-exception')[0]?.state, 'escalated');
    assert.equal(launches.length, 2);
    await tick(70); settle(71);
    await tick(100);
    assert.equal(launches.length, 3);
    await tick(130);
    assert.equal(launches.length, 4);
    assert.equal(posts.length, 1);
    ctx.recorder.event('doctor.repair', { retried: 101, incomplete: 102 });
    return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
