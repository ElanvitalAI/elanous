import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerTestRoot } from '../ux-sim/sim-world/ops/ledger-test-root.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import { runHeldRowsHour } from '../ux-sim/sim-world/ops/ledger-writes-only-real-changes.js';

test('the direct hour scene agrees with the append-only ledger', () => {
  const rows = runHeldRowsHour(0);
  expect(rows.after).toBe(rows.baseline);
  expect(rows.before).toBeGreaterThan(rows.after);
}, 120_000); // 출처: #54038 대체 장면 직접 검증의 시간 제한.

test('ops pack runs the registered scene through the isolated CLI', async () => {
  const root = mkdtempSync(join(ledgerTestRoot(), 'held-scene-cli-'));
  try {
    const id = 'LEDGER-WRITES-ONLY-REAL-CHANGES';
    // 출처: #54038 대체 요청의 다섯 seed 및 각 CLI 실행의 제한 시간.
    for (let seed = 0; seed < 5; seed++) {
      const runId = `${id}-${seed}`;
      const result = await simCli(['sim', 'world', 'run', 'ops', '--only', id, '--seed', String(seed), '--run-id', runId],
        { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000 });
      const summaryPath = join(root, 'sim-world', runId, 'summary.json');
      if (result.exitCode !== 0) throw new Error(`scene CLI failed: ${result.stdout}\n${result.stderr}\n${readFileSync(summaryPath, 'utf8')}`);
      const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
      expect(summary.ok).toBe(true);
      expect(summary.scenarios.map((r: { scenario: string; verdict: string }) => [r.scenario, r.verdict])).toEqual([[id, 'pass']]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000); // 출처: #54038 대체 장면 CLI 검증의 전체 제한 시간.
