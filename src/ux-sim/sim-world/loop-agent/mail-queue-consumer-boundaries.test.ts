import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { eagerMailQueueEdges, simWorldScenarios } from './mail-queue-consumer-boundaries.js';

test('distinguishes eager edges from leaf types and call-time loads', () => {
  expect(eagerMailQueueEdges(`
    import type { MailQueueEnv } from './mail-queue-contract.js';
    export type { QueueItem } from './mail-queue-kind.js';
    export const load = () => import('./mail-queue-kind.js');
    export function loadSync() { return require('./mail-queue-kind.js'); }
  `)).toEqual([]);
  expect(eagerMailQueueEdges(`
    import { createMailQueueBody } from './mail-queue-kind.js';
    export { liveMailQueueDeps } from './mail-queue-kind.js';
    const queue = require('./mail-queue-kind.js');
  `)).toEqual([2, 3, 4]);
});

test('the scene records a clean boundary for each real consumer', async () => {
  const events: unknown[] = [];
  const ctx = {
    recorder: {
      event(name: string, data?: Readonly<Record<string, unknown>>) {
        events.push({ name, data });
      },
    },
  } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([
    { name: 'mail-queue.synthetic-boundary-inspected', data: expect.objectContaining({ eagerLines: [1] }) },
    { name: 'mail-queue.synthetic-boundary-inspected', data: expect.objectContaining({ eagerLines: [] }) },
    { name: 'mail-queue.boundary-inspected', data: { consumer: 'graph-body.ts', eagerLines: [] } },
    { name: 'mail-queue.boundary-inspected', data: { consumer: 'land-graph-kind.ts', eagerLines: [] } },
  ]);
});
