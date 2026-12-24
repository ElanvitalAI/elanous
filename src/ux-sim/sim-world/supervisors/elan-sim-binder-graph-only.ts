import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { elanSimBodyRuns, runElanSimFile, runElanSimScene } from '../../elan-sim/run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-GUARDIAN-DOCTOR-GRAPH-ONLY',
  title: 'Graph-only guardian skips sleeping ticks and runs its pulse',
  async run(ctx) {
    const file = resolve(import.meta.dir, '../../elan-sim/scenes/guardian/GUARDIAN-HQ-SWAP-94-SELF-MAIL-1213.yaml');
    const before = elanSimBodyRuns.n;
    const parsed = parseElanSimScene(readFileSync(file, 'utf8'));
    assert.ok(parsed.scene, parsed.errors.join('\n'));
    const sleeping = await runElanSimScene({ ...parsed.scene, ticks: parsed.scene.ticks.slice(0, 1), expect: [] }, { universeRoot: ctx.universeRoot });
    assert.equal(sleeping.verdict, 'pass');
    assert.equal(sleeping.kind, 'guardian.pulse');
    assert.equal(sleeping.ticks[0]?.woke, false);
    assert.equal(elanSimBodyRuns.n - before, 0);
    const active = await runElanSimFile(file, 'guardian', { universeRoot: ctx.universeRoot });
    assert.equal(active.receipt?.verdict, 'pass', active.receipt?.reason ?? active.errors.join(', '));
    assert.deepEqual(active.receipt?.ticks.map(t => t.woke), [false, true, true]);
    assert.deepEqual(active.receipt?.ticks.map(t => t.events.filter(e => e.kind === 'acted' && e.row === 'ack').length), [0, 1, 0]);
    assert.deepEqual(active.receipt?.ticks.map(t => t.resources.brainCalls), [0, 0, 0]);
    const cards = active.receipt!.ticks.flatMap(t => t.events.filter(e => e.kind === 'card'));
    assert.equal(cards.length, 1);
    assert.equal(cards[0]!.to, 'OP');
    assert.match(cards[0]!.detail, /memory-low/);
    assert.match(cards[0]!.detail, /94%/);
    assert.equal(elanSimBodyRuns.n - before, 2);
    assert.match(active.receipt!.ticks[1]!.judgement, /guardian pulse:/);
    const doctorFile = resolve(import.meta.dir, '../../elan-sim/scenes/bottleneck-doctor/DOCTOR-GRAPH-ONLY.yaml');
    const doctor = await runElanSimFile(doctorFile, 'bottleneck-doctor', { universeRoot: ctx.universeRoot });
    assert.equal(doctor.receipt?.verdict, 'pass', doctor.receipt?.reason ?? doctor.errors.join(', '));
    assert.equal(doctor.receipt?.kind, 'bottleneck-doctor.diagnose');
    assert.deepEqual(doctor.receipt?.ticks.map(t => t.events.filter(e => e.row === 'prescribe').length), [0, 1, 0]);
    assert.equal(doctor.receipt?.ticks[1]?.events.find(e => e.row === 'prescribe')?.detail, 'lands_per_hour lands_per_hour>=50');
    assert.match(doctor.receipt!.ticks[2]!.judgement, /ongoing/);
    ctx.recorder.event('guardian.graph-only', { verdict: active.receipt!.verdict, sleepingCalls: 0, doctor: doctor.receipt!.verdict });
    return { ok: true };
  },
}];
