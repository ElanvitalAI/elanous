import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { exercisePush } from './GOAL-CEO-MARK-PREPUSH-CHECK-PROOF.js';

const only = 'GOAL-CEO-MARK-PREPUSH-CHECK-PROOF';
const packRoot = resolve(import.meta.dir, '../../worlds');

test('PUBLIC-EXPORT refusal and recovery pass on legacy and graph', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'push-pack-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect', 'supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);

test('disabling PUBLIC-EXPORT in the installed hook turns both doors RED', () => {
  const observed = exercisePush(tmpdir(), dir => {
    const hook = join(dir, 'check.ts');
    const source = readFileSync(hook, 'utf8');
    const call = 'await checkPublicExport(base, head);';
    expect(source).toContain(call);
    writeFileSync(hook, source.replace(call, ''));
  });
  expect(observed).toEqual({
    local: false, restarted: false, ship: false, identifier: false, mixedMarker: false, repaired: true,
  });
}, 120_000);
