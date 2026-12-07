import {
  checkRelayCutover,
  type RelayCutoverObservation,
  type RelayCutoverPolicy,
} from '../../../kit/ops-work/webchat-relay-cutover.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEBCHAT-RELAY-TO-USER-OPS',
  title: 'Two migrated Webchat relays pass the source host disposal gate',
  async run(ctx) {
    const now = Date.parse('2026-12-07T00:00:00Z');
    const policy: RelayCutoverPolicy = {
      sourceHost: 'sim-legacy-edge',
      destinationProject: 'sim-user-project',
      pinPrefix: 'sim-relay-',
      maxAgeSeconds: 300,
    };
    const originalPins = ['sim-relay-one', 'sim-relay-two'];
    const [first, second] = originalPins.map(name => ({
      name, project: policy.destinationProject, publicRequestSucceeded: true, servedFromHost: 'sim-user-edge',
    }));
    const drained: RelayCutoverObservation = {
      observedAt: new Date(now).toISOString(),
      originalPins,
      source: { host: policy.sourceHost, remainingDependencies: [] },
      pins: [first, second],
    };
    const cases: Array<[string, unknown, boolean]> = [
      ['only-one-pin-migrated', { ...drained, pins: [first] }, false],
      ['wrong-pin', { ...drained, pins: [first, { ...second, name: 'sim-relay-other' }] }, false],
      ['duplicate-pin-evidence', { ...drained, pins: [first, second, second] }, false],
      ['source-still-serves', { ...drained, pins: [first, { ...second, servedFromHost: policy.sourceHost }] }, false],
      ['wrong-project', { ...drained, pins: [first, { ...second, project: 'sim-old-project' }] }, false],
      ['public-request-failed', { ...drained, pins: [first, { ...second, publicRequestSucceeded: false }] }, false],
      ['source-still-needed', { ...drained, source: { ...drained.source, remainingDependencies: ['sim-worker'] } }, false],
      ['source-inventory-missing', { ...drained, source: { host: policy.sourceHost } }, false],
      ['stale-evidence', { ...drained, observedAt: new Date(now - 301_000).toISOString() }, false],
      ['both-pins-migrated-and-source-drained', drained, true],
    ];
    const mismatches = [];
    for (const [step, observation, expected] of cases) {
      const verdict = checkRelayCutover(policy, observation, now);
      ctx.recorder.event('webchat-relay.disposal-gate', { step, ...verdict });
      if (verdict.ready !== expected) mismatches.push({ step, expected, verdict });
    }
    return mismatches.length ? { ok: false, diff: JSON.stringify(mismatches) } : { ok: true };
  },
}];
