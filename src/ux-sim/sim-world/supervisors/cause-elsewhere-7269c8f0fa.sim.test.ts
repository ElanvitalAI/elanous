import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`CAUSE-ELSEWHERE-7269C8F0FA uses the real bot home without the duplicate model (${engine})`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'bots-home-supervisor-'));
    try {
      const result = await runSimWorlds({ worldId: 'supervisors', only: 'CAUSE-ELSEWHERE-7269C8F0FA', engine, seed: 1, stateRoot, runId: `bots-home-supervisor-${engine}`, isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios).toEqual([expect.objectContaining({ expected: 'green', actual: 'pass', verdict: 'pass' })]);
      expect(result.ok).toBe(true);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
}
