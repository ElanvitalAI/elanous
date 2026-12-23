import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readTailRows } from '../../../kit/pipeline-check/probes.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type TickReport } from '../../../loop-agent/runtime.js';
import { createBody, liveDeps, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { pregateLane } from '../../../loop-agent/bodies/run-lifecycle-shared.js';
import type { SimWorldScenario } from '../types.js';

const epoch = Date.parse('2026-12-22T00:14:00Z');
const count = 613; // 12-22 incident cohort
const MiB = 1024 * 1024;

function world(root: string) {
  const card = loadCard('run-doctor');
  const home = agentHome(root, card.id);
  const ledger = join(root, 'run-ledger');
  mkdirSync(ledger, { recursive: true });
  const clock = { ms: 0 };
  const receipts: number[] = [], runs: string[] = [];
  const live = liveDeps(root, card.address, {
    seatRoot: root,
    spawnReceipt(_cmd, args, options) {
      receipts.push(Number(basename(join(args[1]!, '..')).split('-')[0]));
      clock.ms += Math.min(options.timeout!, 1000);
      return { status: 0, stdout: '{"steps":[{"exit":1}]}' };
    },
    readRunRows(path, bytes) {
      runs.push(basename(path));
      clock.ms += 200;
      return readTailRows(path, bytes);
    },
  });
  const cost = { ms: 0 };
  const deps: RunDoctorDeps = {
    monotonicNow: () => clock.ms,
    redGates: live.redGates, greens: () => new Map(), failedRuns: live.failedRuns,
    diagnoses: live.diagnoses, writeDiagnosis: (...args) => { clock.ms += cost.ms; return live.writeDiagnosis(...args); }, retries: live.retries,
    recordRunVisit() {}, hosts: () => [], inflight: () => false, retry: live.retry, recordRetry: live.recordRetry,
  };
  function receipt(pr: number, missing = false) {
    const dir = join(pregateLane('PREGATE-RED', root), `${pr}-abcdef123456-${card.id}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ stages: ['focused'], ...(missing ? { head: '' } : {}) }));
    const time = new Date(epoch - pr * 1000);
    utimesSync(dir, time, time);
  }
  function run(i: number, large = false) {
    const path = join(ledger, `${i}.jsonl`);
    const stop = (cls: string) => JSON.stringify({ timestamp: new Date(epoch).toISOString(), event: 'stop', data: { class: cls } });
    writeFileSync(path, '');
    if (large) {
      writeFileSync(path, stop('obsolete') + '\n');
      truncateSync(path, 60 * MiB);
    }
    appendFileSync(path, '\n' + stop('pod-died') + '\n');
    const time = new Date(epoch - i * 1000);
    utimesSync(path, time, time);
  }
  async function tick(index: number, exhaust = false, reserve = true, actCostMs = 0) {
    clock.ms = 0; cost.ms = actCostMs;
    const now = new Date(epoch + index * 60_000);
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const body = createBody({ stateRoot: root, card }, deps);
    const entry = exhaust ? { ...body, plan(...args: Parameters<typeof body.plan>) {
      clock.ms += 120_000; // synthetic preemption between planning and dispatch
      return body.plan(...args);
    } } : body;
    const { tick_act_reserve_sec: _reserve, ...bare } = card.policies!;
    await runLockedTick(home, () => tickAgent(reserve ? card : { ...card, policies: bare }, entry, {
      memory, post: () => null, beat() {}, speak() {}, llm: null,
    }, now, { clockMs: deps.monotonicNow }), () => now);
    const report: TickReport = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'));
    assert(!report.error, report.error);
    return { report, marks: memory.readState().marks };
  }
  return { tick, receipt, run, receipts, runs, deps, clock };
}

function scene(id: string, title: string, check: (w: ReturnType<typeof world>) => Promise<unknown>): SimWorldScenario {
  return { id, title, async run(ctx) {
    try {
      const result = await check(world(ctx.universeRoot));
      ctx.recorder.event('doctor.observe', { id, result });
      return { ok: true };
    } catch (error) { return { ok: false, reason: title, diff: String(error) }; }
  } };
}

export const simWorldScenarios = [
  scene('GOAL-RUN-DOCTOR-OBSERVE-BOUNDED-PROOF', 'Slow receipts leave room for repairs', async w => {
    for (let i = count; i > 0; i--) w.receipt(i);
    w.deps.loopStalls = () => { w.clock.ms += 30_000; return []; };
    const { report, marks } = await w.tick(0);
    assert.equal(report.acted.length, 4);
    assert.equal(report.planned, 4);
    assert.equal(w.deps.diagnoses().length, 4);
    assert.equal(report.budget?.phases.observe, 45);
    assert.equal(report.phaseMs?.redGates, 45_000);
    assert.equal(marks?.['pending:red-receipts']?.split('\n').length, 568);
    for (let i = 1; i < 14; i++) await w.tick(i); // half of each tick belongs to the acts
    assert.deepEqual(w.receipts, Array.from({ length: count }, (_, i) => i + 1));
    return { covered: w.receipts.length, ticks: 14, acted: report.acted.length };
  }),
  scene('RUN-DOCTOR-LEDGER-CURSOR', 'New arrivals wait behind unfinished runs', async w => {
    for (let i = 1; i <= count; i++) w.run(i);
    const { report, marks } = await w.tick(0);
    assert.equal(report.subjects, 100);
    assert.equal(report.phaseMs?.runLedgers, 20_000);
    assert.equal(report.acted.length, 4);
    assert.equal(JSON.parse(marks?.['pending:run-ledgers'] ?? '[]').length, 513);
    w.run(0);
    for (let i = 1; i < 7; i++) await w.tick(i);
    assert.deepEqual(w.runs, Array.from({ length: count }, (_, i) => `${i + 1}.jsonl`));
    await w.tick(7);
    assert.equal(w.runs[count], '0.jsonl');
    return { covered: count, ticks: 7 };
  }),
  scene('RUN-DOCTOR-TAIL-BOUND', 'Large run evidence uses the tail', async w => {
    w.run(1, true);
    const before = process.memoryUsage().rss;
    const { report } = await w.tick(0);
    const delta = process.memoryUsage().rss - before;
    assert.equal(report.acted.length, 1);
    assert.match(w.deps.diagnoses()[0]!.cls, /pod-died/);
    assert(delta < 48 * MiB, `RSS grew by ${delta} bytes`);
    return { delta };
  }),
  scene('RUN-DOCTOR-MISSING-HEAD', 'One missing head stays unreadable', async w => {
    w.receipt(1); w.receipt(2, true); w.receipt(3);
    const { report, marks } = await w.tick(0);
    assert.deepEqual(w.receipts, [1, 3]);
    assert.equal(report.acted.length, 2);
    assert.match(marks?.['doctor:missing-head'] ?? '', /^2-/);
    assert.equal(report.kpiOk, null);
  }),
  scene('RUN-DOCTOR-RULES-ACT-WHEN-LATE', 'Planned repairs run after observe and the brain spent the tick', async w => {
    for (let i = 1; i <= 30; i++) w.receipt(i);
    const { report } = await w.tick(0, true);
    assert.equal(report.acted.length, 4); // rights.max_per_tick still caps one tick
    assert.equal(report.failed.length + report.refused.length, 0);
    const next = await w.tick(1, true);
    assert.equal(next.report.acted.length, 4);
    assert.equal(new Set([...report.acted, ...next.report.acted]).size, 8);
  }),
  scene('RUN-DOCTOR-ACT-SHARE-ENDS', 'A late tick acts for the reserve only, and what did not start runs next tick', async w => {
    for (let i = 1; i <= 8; i++) w.receipt(i);
    const late = await w.tick(0, true, true, 7_000); // starts at 0, 7 and 14 s of the 15 s
    assert.equal(late.report.acted.length, 3);
    assert(late.report.budget?.deferred.includes('act'));
    const next = await w.tick(1, false, true, 7_000);
    assert.equal(new Set([...late.report.acted, ...next.report.acted]).size, 7); // 3 + the cap of 4, none twice
  }),
  scene('RUN-DOCTOR-BUDGET-RED', 'Without an act reserve a preempted dispatch is red', async w => {
    w.receipt(1);
    const { report } = await w.tick(0, true, false);
    assert.equal(report.planned, 1);
    assert.equal(report.acted.length, 0);
    assert.equal(report.kpiOk, false);
    assert.match(report.kpiLine, /RED: act budget exhausted/);
    assert(report.budget?.deferred.includes('act'));
  }),
];
