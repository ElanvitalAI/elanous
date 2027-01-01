import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('The chat of the person\'s own phone is the owner\'s chat', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'phone-owner-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'PHONE-KEY-IS-THE-OWNER', stateRoot, runId: 'phone-owner', engine: 'legacy', seed: 1, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/PHONE-KEY-IS-THE-OWNER.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);
