import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

setDefaultTimeout(240_000);
const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit desktop/DESIGN-HOME-ONE-LINE-TO-LINK-UI passes on both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-design-home-one-line-'));
  tempDirs.push(parent);
  for (const engine of ['legacy', 'graph'] as const) {
    const result = await runSimKit({
      ref: 'desktop/DESIGN-HOME-ONE-LINE-TO-LINK-UI',
      seeds: [1, 2],
      engine,
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['DESIGN-HOME-ONE-LINE-TO-LINK-UI']);
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
  }
});
