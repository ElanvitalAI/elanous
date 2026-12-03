import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { sandboxedRunnerCommand } from '../../world.js';
import { runSimWorlds } from '../kernel.js';

const sandboxUsable = (() => { try { sandboxedRunnerCommand(tmpdir(), process.cwd()); return true; } catch { return false; } })();

// 출처: ELS-AGENT-DIRECT-MESSAGE doneCriterion — worker WORKER-BINDINGS seeds 1..5 across both legacy and graph engines.
const targetSeeds = [1, 2, 3, 4, 5] as const;

test('worker WORKER-BINDINGS passes across seeds 1-5 on both legacy and graph engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-bindings-sim-'));
  try {
    const verdicts: string[] = [];
    for (const seed of targetSeeds) {
      const summary = await runSimWorlds({
        worldId: 'worker',
        seed,
        engine: 'both',
        only: 'WORKER-BINDINGS',
        expectBaseFile: null,
        stateRoot: root,
        runId: `wb-both-${seed}`,
        isolate: 'inline',
      });
      expect(summary.ok).toBe(true);
      for (const row of summary.scenarios) verdicts.push(`${row.engine}:${seed}:${row.scenario}:${row.verdict}`);
    }
    expect(verdicts).toEqual([
      'legacy:1:WORKER-BINDINGS:pass',
      'graph:1:WORKER-BINDINGS:pass',
      'legacy:2:WORKER-BINDINGS:pass',
      'graph:2:WORKER-BINDINGS:pass',
      'legacy:3:WORKER-BINDINGS:pass',
      'graph:3:WORKER-BINDINGS:pass',
      'legacy:4:WORKER-BINDINGS:pass',
      'graph:4:WORKER-BINDINGS:pass',
      'legacy:5:WORKER-BINDINGS:pass',
      'graph:5:WORKER-BINDINGS:pass',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000); // 출처: kernel.test.ts inline runs — allowance for 10 engine x seed runs on a loaded gate host.

test.skipIf(!sandboxUsable)('worker WORKER-BINDINGS passes inside OS network-zero sandbox (no UDS EPERM infra-error)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-bindings-sandbox-'));
  try {
    const res = await simCli([
      'sim', 'world', 'run', 'worker',
      '--only', 'WORKER-BINDINGS',
      '--engine', 'both',
      '--seed', '1',
      '--run-id', 'wb-sandbox-1',
    ], {
      mode: 'spawn',
      stateRoot: root,
      allowPaths: [['sim', 'world', 'run']],
      timeoutMs: 60_000,
    });
    const summary = JSON.parse(readFileSync(join(root, 'sim-world', 'wb-sandbox-1', 'summary.json'), 'utf8')) as {
      ok: boolean;
      counts: { pass: number; infraError?: number; 'infra-error'?: number };
    };
    expect(res.exitCode).toBe(0);
    expect(summary.ok).toBe(true);
    expect(summary.counts.pass).toBe(2);
    expect(summary.counts['infra-error'] ?? 0).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
