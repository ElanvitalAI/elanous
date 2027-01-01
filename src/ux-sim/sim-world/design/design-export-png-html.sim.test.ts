import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

for (const scene of ['DESIGN-EXPORT-PNG-HTML', 'DESIGN-EXPORT-REPEAT', 'DESIGN-EXPORT-PREVIEW-PARITY', 'DESIGN-EXPORT-ANY-LANGUAGE']) {
  test(`SimKit design/${scene} exports the saved frame through the route (3 seeds)`, async () => {
    const parent = mkdtempSync(join(tmpdir(), 'sim-design-export-'));
    tempDirs.push(parent);
    const result = await runSimKit({
      ref: `design/${scene}`,
      seeds: [1, 2, 3],
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual([scene]);
    expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
  }, 120_000);
}
