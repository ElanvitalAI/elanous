import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simCli } from '../../in-process-cli.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

test('BLOCKED-WAKE-EVENTS uses the lane ledger across three seeds', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'blocked-wake-'));
  try {
    for (const seed of [1, 2, 3]) {
      const { rows } = await runSimWorldPackInProcess({ world: 'graph', only: 'BLOCKED-WAKE-EVENTS', seed,
        engine: 'both', packRoot, expectFile: join(packRoot, 'expect/graph/blocked-wake-events.json'), expectBaseFile: null, runDir });
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.actual, row.diffFirstLine ?? undefined).toBe('pass');
        expect(row.verdict).toBe('pass');
      }
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 20000);

test('tree CLI runs the synthetic wake scene in an isolated config', async () => {
  const root = mkdtempSync(join(tmpdir(), 'blocked-wake-cli-'));
  try {
    const cli = await simCli(['--config-dir', root, 'sim', 'run', 'graph/BLOCKED-WAKE-EVENTS', '--seeds', '1'],
      { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'run']], timeoutMs: 60000 });
    expect(cli.exitCode, cli.stderr).toBe(0);
    expect(cli.stdout).toContain('GREEN graph:graph/BLOCKED-WAKE-EVENTS');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90000);
