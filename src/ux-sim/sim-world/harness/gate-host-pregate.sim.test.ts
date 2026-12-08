import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

// CHILD-HARNESS-BATCH-REMOTE-SPAWN-5-1 (GATE-HOST-PREGATE): the refreshed remote-spawn slice passes the real
// gate-host pregate path — the REAL co-located regression test (src/harness/self-send-remote.test.ts) runs green
// through the real bun binary, and the REAL changed-file typecheck entry (scripts/ci-typecheck-changed.ts --local,
// merge-base scope, no file arguments) is clean — judged against the GREEN table row.
test('GATE-HOST-PREGATE passes the real pregate path against the green table row', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-host-pregate-'));
  try {
    const result = await runSimWorlds({ worldId: 'harness', seed: 1, engine: 'legacy', only: 'GATE-HOST-PREGATE',
      expectBaseFile: null, stateRoot: root, runId: 'gate-host-pregate', isolate: 'inline' });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ scenario: 'GATE-HOST-PREGATE', actual: 'pass', verdict: 'pass' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 600_000); // 출처: 실측 — focused bun test ~1.2s ⊕ changed-tsc 게이트(변경 반경 tsc, 수 분 허용)
