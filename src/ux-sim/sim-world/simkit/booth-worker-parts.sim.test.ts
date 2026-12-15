import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { runSimKit } from '../../simkit/run.js';

test('BOOTH-WORKER-PARTS done-when through both SimKit engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'booth-worker-parts-'));
  try {
    const expectFile = join(parent, 'expect.json');
    const entries = Object.fromEntries(['', '-EDGES', '-EVENT'].map(suffix => [
      'simkit/BOOTH-WORKER-PARTS' + suffix,
      { expect: 'green', greenSince: '2026-12-14', reason: 'The real policy judge returns the expected decision.' },
    ]));
    writeFileSync(expectFile, JSON.stringify({ schema: 1, entries }));
    const result = await runSimKit({
      ref: 'simkit/booth-worker-parts', seeds: [1, 2, 3], isolate: 'inline', parent, publish: () => null, sourceHead: null,
      runWorlds: options => runSimWorlds({ ...options, expectFile }),
    });
    expect({ verdict: result.receipt.verdict, why: result.receipt.why }).toEqual({ verdict: 'green', why: [] });
    expect(result.receipt.totals).toMatchObject({ runs: 9, pass: 9, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
