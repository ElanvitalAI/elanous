import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_ID, GUARDIAN_SUPERVISOR, GUARDIAN_DEMOTERS } from '../../../guardian-agent/body.js';
import { guardianSubs } from '../../../guardian-agent/def.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { readTickProgress } from '../../../kit/loop-tick-budget/index.js';
import type { SimWorldScenario } from '../types.js';

const start = Date.parse('2026-12-12T00:00:00Z');
const progress = (root: string) => readTickProgress(join(root, 'loop-agents/guardian/tick-progress.json'));

export function pulse(root: string, mode: 'budget' | 'kill' | 'resume' | 'clean') {
  const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  if (mode === 'budget' || mode === 'kill') {
    const state = memory.readState();
    for (const sub of guardianSubs()) {
      if (!['pulse', 'lease', 'fuel'].includes(sub.id)) state.sent[`spawn:${sub.id}`] = '2026-12-12T00:00:00.000Z';
    }
    memory.writeState(state);
  }
  const now = new Date(start + (mode === 'resume' ? 1000 : mode === 'clean' ? 2000 : 0));
  let time = now.getTime();
  const beats: number[] = [];
  const append = memory.appendCase;
  memory.appendCase = row => {
    append(row);
    if (row.kind !== 'spawn') return;
    if (mode === 'kill' && row.subject === 'lease-1' && row.why.startsWith('open')) process.kill(process.pid, 'SIGKILL');
    if (row.why.startsWith('close')) time += mode === 'budget' ? 120_000 : 1000;
  };
  const report = runResidentPulse({
    stateRoot: root, memory, now, clock: () => time, beat: count => beats.push(count),
    probes: () => [], supervisors: () => [], credentials: () => [], scanSecrets: () => [],
    fuelSnapshot: () => null, refreshFuel: () => {}, post: () => 1,
    heavy: () => ({
      view: { now, probes: [], procs: new Map(), registry: new Map(), ready: { total: 0, p0: 0 }, hands: [] },
      ports: { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: () => 1, audit: () => {} },
      close: () => {},
    }),
  });
  return { ids: report.spawned.map(s => s.split('(')[0]), deferred: report.deferred ?? [], beats };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-TICK-BUDGET-ADOPT-GUARDIAN',
  title: 'Guardian checkpoints due subs and resumes after a mid-pulse kill',
  async run(ctx) {
    const small = join(ctx.universeRoot, 'small');
    const result = pulse(small, 'budget');
    ctx.recorder.event('guardian.budget', { ...result, progress: progress(small) });
    assert.deepEqual(result.ids, ['pulse', 'lease']);
    assert.deepEqual(result.deferred, ['fuel']);
    assert.deepEqual(result.beats.slice(0, 2), [1, 2]);
    assert.equal(progress(small)?.dirty, 3);
    assert.equal(progress(small)?.deferred, 1);
    assert.deepEqual(pulse(small, 'resume').ids, ['fuel']);
    assert.deepEqual(pulse(small, 'clean').ids, []);

    const root = join(ctx.universeRoot, 'interrupted');
    const child = Bun.spawnSync([process.execPath, '-e',
      `import { pulse } from ${JSON.stringify(import.meta.path)}; pulse(${JSON.stringify(root)}, 'kill')`]);
    assert.equal(child.signalCode, 'SIGKILL', child.stderr.toString());
    const saved = progress(root);
    ctx.recorder.event('guardian.interrupted', { saved });
    assert(saved);
    assert.equal(saved.cursor, 'lease');
    assert.equal(saved.processed, 1);
    assert.equal(saved.heartbeatAt, '2026-12-12T00:00:01.000Z');
    assert.deepEqual(saved.done, { pulse: '2026-12-12T00:00:00.000Z' });
    assert.equal(saved.endedAt, undefined);
    const resumed = pulse(root, 'resume');
    ctx.recorder.event('guardian.resumed', { ...resumed, progress: progress(root) });
    assert.deepEqual(resumed.ids, ['lease', 'fuel']);
    assert.equal(progress(root)?.deferred, 0);
    assert.equal(progress(root)?.cursor, null);
    return { ok: true };
  },
}];
