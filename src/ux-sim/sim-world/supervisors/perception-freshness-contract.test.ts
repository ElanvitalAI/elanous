import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadPolicy, readPerception } from '../../../kit/signal-receptors/index.js';
import { simCli } from '../../in-process-cli.js';
import { evaluatePerceptionFreshness } from '../../../perception/freshness-contract.js';

describe('perception freshness contract', () => {
  const now = new Date('2026-12-11T12:00:00.000Z');
  test('accepts fresh observations and rejects stale or missing observations', () => {
    expect(evaluatePerceptionFreshness({ observedAt: '2026-12-11T11:59:00.000Z', now }).status).toBe('fresh');
    const stale = evaluatePerceptionFreshness({ observedAt: '2026-12-10T12:00:00.000Z', now });
    expect(stale.status).toBe('stale');
    expect(stale.reason).toBe('perception-stale');
    expect(evaluatePerceptionFreshness({ observedAt: null, now }).reason).toBe('perception-stale');
  });
  test('the real perception reader rejects an invalid successful-run timestamp', () => {
    const root = mkdtempSync(join(tmpdir(), 'perception-ledger-'));
    try {
      const policy = loadPolicy('graphs/policies/signal-receptors.yaml');
      const receptor = policy.receptors[0]!;
      const ledger = join(root, policy.ledger);
      mkdirSync(dirname(ledger), { recursive: true });
      const writeRun = (at: string) => writeFileSync(ledger, JSON.stringify({ t: 'run', at, receptor: receptor.id, ok: true, credits: 0, items: 0, fresh: 0, errors: [] }) + '\n');
      writeRun('invalid');
      const result = readPerception({ stateRoot: root, policy, route: receptor.routes[0]!, now });
      expect(result.freshness.find(row => row.receptor === receptor.id)?.stale).toBe(true);
      writeRun('2026-12-11T11:59:00.000Z');
      const fresh = readPerception({ stateRoot: root, policy, route: receptor.routes[0]!, now });
      expect(fresh.signals).toEqual([]);
      expect(fresh.freshness.find(row => row.receptor === receptor.id)).toEqual({ receptor: receptor.id, lastOkAt: '2026-12-11T11:59:00.000Z', ageMin: 1, stale: false });
      writeRun('2026-12-11T12:01:00.000Z');
      expect(readPerception({ stateRoot: root, policy, route: receptor.routes[0]!, now }).freshness.find(row => row.receptor === receptor.id)).toEqual({ receptor: receptor.id, lastOkAt: '2026-12-11T12:01:00.000Z', ageMin: -1, stale: false });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test('the tree CLI runs the registered synthetic-event scene in an isolated test universe', async () => {
    const root = mkdtempSync(join(tmpdir(), 'perception-freshness-'));
    try {
      const result = await simCli(['--config-dir', root, 'sim', 'world', 'run', 'supervisors', '--only', 'PERCEPTION-FRESHNESS-CONTRACT', '--seed', '1'], {
        mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']],
      });
      expect(result.exitCode).toBe(0);
      const summary = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
      expect(summary.ok).toBe(true);
      expect(summary.scenarios).toBe(1);
      expect(summary.counts.pass).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
});
