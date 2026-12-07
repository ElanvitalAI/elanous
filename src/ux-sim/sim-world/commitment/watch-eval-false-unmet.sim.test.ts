import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('SimKit discovers and passes the canonical watch-eval-false-unmet scene', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'watch-eval-false-unmet-sim-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'commitment/WATCH-EVAL-FALSE-UNMET',
      seeds: [1],
      isolate: 'inline',
      parent,
      // The synthetic scene never opens a listener.
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null,
      sourceHead: null,
    });
    expect(graphStatus, [...receipt.events, ...receipt.why].join('\n')).toBe('done');
    expect(receipt.scenes).toEqual(['WATCH-EVAL-FALSE-UNMET']);
    expect(receipt.verdict, JSON.stringify(receipt.runs)).toBe('green');
    expect(receipt.runs[0]?.verdicts).toEqual({ graph: 'pass', legacy: 'pass' });
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, xfail: 0, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
