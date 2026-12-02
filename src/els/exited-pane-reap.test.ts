// ELS-EXITED-PANE-REAP (0.4.4 P1) — policy YAML (30m) · archive + reap · worker registry reflection ·
// live pane refusal · macrophage shared path · SIM-WORLD E-EXITED-PANE-REAP (seeds 1..5 × legacy + graph).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadExitedPaneReapPolicy } from './exited-archive.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('ELS-EXITED-PANE-REAP', () => {
  test('loads shipped graphs/policies/els-exited-pane-reap.yaml (30 min retention) and falls back safely on invalid YAML', () => {
    const shipped = loadExitedPaneReapPolicy();
    expect(shipped.retentionMinutes).toBe(30);
    expect(shipped.retentionMs).toBe(1_800_000);
    expect(shipped.archiveDir).toBe('els/reaped-panes');
    expect(shipped.operatorCloseExitedOnly).toBe(true);

    const dir = mkdtempSync(join(tmpdir(), 'els-reap-pol-'));
    dirs.push(dir);
    const customPath = join(dir, 'custom.yaml');
    writeFileSync(customPath, 'version: 1\nretention_minutes: 15\narchive_dir: els/custom-reaped\noperator_close_exited_only: true\n');
    const custom = loadExitedPaneReapPolicy(customPath);
    expect(custom.retentionMinutes).toBe(15);
    expect(custom.retentionMs).toBe(900_000);
    expect(custom.archiveDir).toBe('els/custom-reaped');

    const missing = loadExitedPaneReapPolicy(join(dir, 'missing.yaml'));
    expect(missing.retentionMinutes).toBe(30);
  });

  test('SIM-WORLD els/E-EXITED-PANE-REAP passes across seeds 1..5 and both engines (legacy + graph)', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'els-reap-sim-'));
    dirs.push(stateRoot);
    for (const seed of [1, 2, 3, 4, 5]) {
      const summary = await runSimWorlds({
        worldId: 'els',
        seed,
        engine: 'both',
        only: 'E-EXITED-PANE-REAP',
        expectBaseFile: null,
        runId: `els-exited-reap-s${seed}`,
        stateRoot,
        isolate: 'inline',
      });
      expect(summary.ok).toBe(true);
      expect(summary.counts.pass).toBe(2);
      expect(summary.counts.regression).toBe(0);
    }
  });
});
