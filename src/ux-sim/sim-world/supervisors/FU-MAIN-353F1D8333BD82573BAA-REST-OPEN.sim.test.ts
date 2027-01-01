import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('registered supply-hole scene claims and resolves the incident', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-main-353f1-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/FU-MAIN-353F1D8333BD82573BAA-REST-OPEN',
      seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    expect(receipt.scenes).toEqual(['FU-MAIN-353F1D8333BD82573BAA-REST-OPEN']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);
