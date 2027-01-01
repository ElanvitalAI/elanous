import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './guest-wish-waits-for-the-internet-rest-open.js';
import type { SimWorldScenarioContext } from '../types.js';

test('supervisor scene exercises the real device door directly', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'guest-wish-direct-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60000);

test('guest wishes wait, retry, time out and survive restart through the device door', async () => {
  const root = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'guest-wish-scene-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: root,
      only: 'GUEST-WISH-WAITS-FOR-THE-INTERNET-REST-OPEN',
      seed: 1, engine: 'both',
      expectFile: join(root, 'expect/supervisors/guest-wish-waits-for-the-internet-rest-open.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map((row) => [row.engine, row.actual, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 60000);
