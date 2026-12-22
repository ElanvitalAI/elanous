import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { processBorn } from '../../../kit/gate-desk/runner.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './desk-collect-finished.js';

const worlds = resolve(import.meta.dir, '../../worlds');
for (const { id, title } of simWorldScenarios) test(`${id}: ${title}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-collect-'));
  try {
    const result = await runSimWorlds({ worldId: 'gate-host', runId: id, only: id, engine: 'both', seed: 1, packRoot: worlds, expectBaseFile: null,
      expectFile: join(worlds, 'expect/gate-host/desk-collect-finished.json'), stateRoot: root, isolate: 'inline' });
    expect([result.ok, result.counts.pass]).toEqual([true, 2]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('the start time of a process is readable and stays the same; a dead pid has none', () => {
  const born = processBorn(process.pid);
  expect(born).toBeTruthy();
  expect(processBorn(process.pid)).toBe(born);
  expect(processBorn(2 ** 30)).toBeNull();
});
