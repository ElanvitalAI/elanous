import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import type { CliWorkerParityEvidence } from './cli-worker-approval.js';

test('W-ELS-LEDGER-LIVE passes for seeds 1-5 on both engines through the kernel', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-world-els-ledger-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorlds({ worldId: 'worker', seed, engine: 'both', only: 'W-ELS-LEDGER-LIVE',
        stateRoot: root, runId: `els-ledger-live-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => `${row.scenario}@${row.engine}:${row.verdict}`).sort()).toEqual([
        'W-ELS-LEDGER-LIVE@graph:pass', 'W-ELS-LEDGER-LIVE@legacy:pass',
      ]);
      expect(result.ok).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('S-L (CLI-WORKER-ADAPTER-6) records fake CLI approval and shell worker parity', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-world-cli-parity-'));
  try {
    const result = await runSimWorlds({ worldId: 'worker', seed: 1, engine: 'both', only: 'WORKER-CLI-APPROVAL',
      stateRoot: root, runId: 'cli-worker-parity', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line) as { kind: string; data: CliWorkerParityEvidence });
      const evidence = events.filter(event => event.kind === 'cli-worker:result').map(event => event.data);
      expect(evidence.map(item => item.engine)).toEqual(['codex', 'claude']);
      for (const item of evidence) {
        expect(item.tabs).toBe(1);
        expect(item.registrations).toBe(1);
        expect(item.approval).toEqual([item.engine === 'codex' ? 'accept' : 'allow']);
        expect(item.approvalBadge).toEqual({ state: 'needs-approval', stalled: false, label: '[? needs-approval]' });
        expect(item.cli).toEqual(item.shell);
        expect(item.shell.doneBadge).toEqual({ state: 'done', stalled: false, label: '[✓ done]' });
        expect(item.shell.stopBadge).toEqual({ state: 'exited', stalled: false, label: '[× exited]' });
        expect(item.shell.stopAccepted).toBe(true);
        expect(item.shell.doneEvents).toHaveLength(1);
        expect(item.shell.stopEvents).toHaveLength(1);
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
