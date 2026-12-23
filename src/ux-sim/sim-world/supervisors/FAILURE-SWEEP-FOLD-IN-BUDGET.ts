import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { conductorDir } from '../../../kit/failure-inbox/close-evidence.js';
import { failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { createBody, liveDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { pregateLane } from '../../../loop-agent/bodies/run-lifecycle-shared.js';
import type { SimWorldScenario } from '../types.js';

const now = Date.parse('2026-12-22T05:00:00Z');
const id = 'FAILURE-SWEEP-FOLD-IN-BUDGET';
export const simWorldScenarios: SimWorldScenario[] = [{ id, title: 'A bounded sweep leaves room for the doctor to act and resumes next tick', async run(ctx) {
  try {
    const root = ctx.universeRoot;
    mkdirSync(conductorDir(root), { recursive: true });
    const ids = Array.from({ length: 8 }, (_, i) => recordFailure(i ? `Another message ${'x'.repeat(i)}` : 'Tab output stalled', { kind: 'loop', ref: `pane-${i}`, evidence: `synthetic ${i}` }, root, now));
    await sweepFailures(root, now, { clock: () => now, brain: async () => 'P0 long STRUCTURAL', register: () => {} });
    const file = join(root, 'failure-inbox.jsonl');
    const rows = failures(root);
    writeFileSync(file, readFileSync(file, 'utf8') + ids.slice(1).map(id => JSON.stringify({ ...rows.find(r => r.id === id)!, line: 'Tab output stalled' })).join('\n') + '\n');
    const closed = () => failures(root).filter(r => r.proof?.startsWith('merged-into')).length;
    const card = loadCard('run-doctor');
    const home = agentHome(root, card.id);
    const dir = join(pregateLane('PREGATE-RED', root), `1-abcdef123456-${card.id}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ stages: ['focused'] }));
    const live = liveDeps(root, card.address, { seatRoot: root, spawnReceipt: () => ({ status: 0, stdout: '{"steps":[{"exit":1}]}' }) });
    const deps = { ...live, monotonicNow: () => closed() * 16000, greens: () => new Map(), hosts: () => [], inflight: () => false };
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const descriptor = Object.getOwnPropertyDescriptor(performance, 'now');
    Object.defineProperty(performance, 'now', { configurable: true, value: deps.monotonicNow });
    try {
      await runLockedTick(home, () => tickAgent(card, createBody({ stateRoot: root, card }, deps), { memory, post: () => null, beat() {}, speak() {}, llm: null }, new Date(now), { clockMs: deps.monotonicNow }), () => new Date(now));
    } finally {
      if (descriptor) Object.defineProperty(performance, 'now', descriptor);
      else delete (performance as unknown as { now?: unknown }).now;
    }
    const report = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'));
    const sweep = JSON.parse(readFileSync(join(root, 'failure-inbox-sweep.json'), 'utf8'));
    assert(!report.error, report.error);
    assert(sweep.fold.left > 0, JSON.stringify(sweep.fold));
    assert.equal(sweep.fold.why, 'no time left');
    assert(report.planned > 0 && report.acted.length > 0, JSON.stringify(report));
    const before = closed();
    const next = await sweepFailures(root, now + 1000, { clock: () => 0, brain: async () => 'P0 long STRUCTURAL', register: () => {} });
    assert(closed() > before && next.fold!.folded.length > 0);
    // An unreadable ledger cannot be reported as an empty, successful fold.
    const ledger = join(conductorDir(root), 'ledger.json');
    const good = readFileSync(ledger, 'utf8');
    writeFileSync(ledger, good.slice(0, Math.floor(good.length / 2)));
    const invalid = await sweepFailures(root, now + 2000, { clock: () => 0, brain: async () => 'P0 long STRUCTURAL', register: () => {} });
    assert.deepEqual(invalid.fold, { folded: [], refused: 0, left: 0, failed: true, why: 'Unreadable fleet ledger' });
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'failure-inbox-sweep.json'), 'utf8')).fold, invalid.fold);
    writeFileSync(ledger, good);
    ctx.recorder.event('bounded-fold', { left: sweep.fold.left, acted: report.acted.length, resumed: next.fold!.folded.length, invalid: invalid.fold.failed });
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'bounded fold and doctor action', diff: String(error) }; }
} }];
