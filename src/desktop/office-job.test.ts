import { expect, test } from 'bun:test';
import { runOfficeJob, type OfficePorts, type OfficeRow } from './office-job.js';

test('unknown guard verdict does not execute the Office step', async () => {
  const rows: OfficeRow[] = [];
  let calls = 0;
  const ports: OfficePorts = {
    owner: 'fixture-owner',
    target: { handle: 'fixture-pc', stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} },
    layers: () => ['api'],
    guard: async () => 'unknown' as 'ready',
    execute: async () => { calls++; return { status: 'done' }; },
    receipt: row => rows.push(row),
  };
  expect(await runOfficeJob([{ layer: 'api' }], ports)).toEqual({ status: 'needs-human' });
  expect(calls).toBe(0);
  expect(rows).toEqual([{ step: 0, layer: 'api', reason: 'input-boundary', status: 'needs-human' }]);
});

test('unknown execution verdict cannot be recorded as done', async () => {
  const rows: OfficeRow[] = [];
  const ports: OfficePorts = {
    owner: 'fixture-owner',
    target: { handle: 'fixture-pc', stopInputs: async () => true, cancelJobs: async () => true, onReconnect: () => () => {} },
    layers: () => ['api'],
    guard: async () => 'ready',
    execute: async () => ({ status: 'unknown' } as unknown as { status: 'done' }),
    receipt: row => rows.push(row),
  };
  expect(await runOfficeJob([{ layer: 'api' }], ports)).toEqual({ status: 'failed' });
  expect(rows).toEqual([
    { step: 0, layer: 'api', reason: 'planned-layer', status: 'selected' },
    { step: 0, layer: 'api', reason: 'planned-layer', status: 'failed' },
  ]);
});
