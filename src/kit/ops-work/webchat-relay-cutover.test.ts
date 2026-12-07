import { expect, test } from 'bun:test';
import { checkRelayCutover, type RelayCutoverObservation } from './webchat-relay-cutover.js';

test('opens disposal only after two distinct public relay pins serve from the destination and the source is drained', () => {
  const policy = {
    sourceHost: 'retiring-edge', destinationProject: 'member-project', pinPrefix: 'relay-',
    // Source: R-TST36. The observation and check share one instant, so any positive fixture window suffices.
    maxAgeSeconds: 1,
  };
  const now = Date.parse('2026-12-07T00:00:00Z');
  const observation: RelayCutoverObservation = {
    originalPins: ['relay-one', 'relay-two'],
    observedAt: new Date(now).toISOString(),
    source: { host: policy.sourceHost, remainingDependencies: [] },
    pins: ['relay-one', 'relay-two'].map(name => ({
      name, project: policy.destinationProject, publicRequestSucceeded: true, servedFromHost: 'member-edge',
    })),
  };
  expect(checkRelayCutover(policy, observation, now)).toEqual({ ready: true, blockers: [] });
});
