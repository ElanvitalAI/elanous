// Done when: the sim world `single-pc-16g` is registered.
// Done when: the single-PC guide routes resource needs to LOCAL and offers only an inline local capsule.
// Done when: local agent memory persists and reloads the literal lesson `use local first`.
// Not yet measured: representative code/research/mission completion, OOM and remote-call counts,
// RAM-aware ladder selection, optional federation and the future-PR acceptance rule.
import { buildSinglePcModel } from '../../../nexus/world/guide/adapters/single-pc.js';
import { emptyFiveLayerSnapshot, loadFiveLayerMemory, saveFiveLayerMemory } from '../../../loop-agent/v3/memory-v34.js';
import { discoverSimWorldIds } from '../world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SINGLE-MACHINE-FIRST-PROFILE',
  title: 'Single-PC world, local guide and persistent memory',
  async run(ctx) {
    const registered = discoverSimWorldIds().includes('single-pc-16g');
    const { model, errors } = buildSinglePcModel(null);
    const guideOk = errors.length === 0 && model.adapter === 'single-pc'
      && model.signals['need.resource'].owner === 'LOCAL'
      && JSON.stringify(model.capsules.map(c => [c.host, c.runtime])) === JSON.stringify([['local', 'inline']]);
    const now = new Date('2026-12-02T22:00:00Z');
    const config = { subscribeRoles: [], lessonToPolicyAfter: 3, effectWindow: 10 };
    const memory = emptyFiveLayerSnapshot(now);
    const saved = saveFiveLayerMemory(ctx.universeRoot, 'single-pc', {
      ...memory, semantic: { ...memory.semantic, knowhow: ['use local first'] },
    }, config);
    const loaded = loadFiveLayerMemory(ctx.universeRoot, 'single-pc', config, now);
    const memoryOk = saved.ok && loaded.ok && JSON.stringify(loaded.memory.semantic.knowhow) === JSON.stringify(['use local first']);
    const checks = [
      { ok: registered, reason: 'single-pc-16g sim world is not registered' },
      { ok: guideOk, reason: 'single-PC guide does not route locally with an inline local capsule' },
      { ok: memoryOk, reason: 'local agent memory does not persist the lesson' },
    ];
    for (const check of checks) ctx.recorder.event('single-pc.check', check);
    const failed = checks.find(check => !check.ok);
    return failed ? { ok: false, diff: failed.reason, reason: failed.reason } : { ok: true };
  },
}];
