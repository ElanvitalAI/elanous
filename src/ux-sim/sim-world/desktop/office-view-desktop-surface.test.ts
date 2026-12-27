import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel';
import { simWorldScenarios } from './office-view-desktop-surface';
import { officeDataSource } from '../../../../apps/pwa/src/lib/office-data';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'office-view-sim-'));
  try {
    const output = await runSimWorldPackInProcess({ world: 'desktop', packRoot: SIM_WORLD_PACK_ROOT,
      only: scene.id, seed: 1, engine: 'both', runDir,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/desktop/office-view-desktop-surface.json'), expectBaseFile: null });
    expect(output.rows.map(({ actual, verdict }) => [actual, verdict])).toEqual([['pass', 'pass'], ['pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

test('live adapter reads the ledger and fails closed without OFFICE-FANOUT-JOB', async () => {
  const calls: string[] = [];
  const client = { async fetchJson<T>(path: string): Promise<T> {
    calls.push(path);
    return { hosts: [{ host: 'synthetic-active', state: 'active', routeHealth: 'healthy' }, { host: 'synthetic-retired', state: 'retired' }] } as T;
  } };
  const source = officeDataSource(client);
  expect(await source.read()).toEqual({ devices: [{ id: 'synthetic-active', health: 'healthy', readiness: 'unknown', currentJob: null }], jobs: [], jobsAvailable: false });
  expect(calls).toEqual(['/v1/ops/world/hosts']);
  await expect(source.start('Check readiness')).rejects.toThrow('office-jobs-unavailable');
  const sentences: string[] = [];
  const connected = officeDataSource(client, { list: async () => [{ id: 'synthetic-existing', state: 'done' }], start: async sentence => { sentences.push(sentence); return { id: 'synthetic-job', state: 'queued' }; } });
  expect((await connected.read()).jobs).toHaveLength(1);
  await expect(connected.start('  ')).rejects.toThrow();
  expect(await connected.start(' Check readiness ')).toEqual({ id: 'synthetic-job', state: 'queued' });
  expect(sentences).toEqual(['Check readiness']);
});
