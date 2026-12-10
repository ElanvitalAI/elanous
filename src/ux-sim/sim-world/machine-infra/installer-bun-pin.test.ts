// INSTALLER-BUN-PIN-MATCH-1 — Capture the origin/main installer .bun-version pinning regression
// under temporary HOME and PREFIX with network boundaries (curl) replaced before implementation.
import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { runInstallerPinProbe } from './installer-bun-pin-repro.js';

const REPO = resolve(import.meta.dir, '../../../..');

describe('INSTALLER-BUN-PIN-MATCH-1 origin/main baseline reproduction', () => {
  test('real installer ignores source archive .bun-version (1.4.9 -> bun-v1.4.2) and leaves mismatched PATH bun unpinned', () => {
    const root = mkdtempSync(join(tmpdir(), 'installer-bun-pin-repro-'));
    try {
      const missingCase = runInstallerPinProbe(join(root, 'missing-bun'), { archivePin: '1.4.9' });
      expect(missingCase.status).toBe(0);
      expect(missingCase.curlCalls).toEqual(['-fsSL https://bun.sh/install']);
      expect(missingCase.bootstrapArgs).toEqual(['bun-v1.4.2']);
      expect(missingCase.pinnedBunInstalled).toBe(true);

      const mismatchCase = runInstallerPinProbe(join(root, 'mismatch-bun'), {
        archivePin: '1.4.2',
        existingPathBunVersion: '1.4.5',
      });
      expect(mismatchCase.status).toBe(0);
      expect(mismatchCase.curlCalls).toEqual([]);
      expect(mismatchCase.bootstrapArgs).toEqual([]);
      expect(mismatchCase.pinnedBunInstalled).toBe(false);
      expect(mismatchCase.wrapperText).toContain('path-bun-bin/bun');
      expect(mismatchCase.stderr).not.toContain('1.4.5');

      const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' });
      expect(head.status).toBe(0);
      expect(head.stdout.trim()).toMatch(/^[0-9a-f]{40}$/u);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('SimKit scene machine-infra/INSTALLER-BUN-PIN-REPRO captures expected-red baseline across both engines', async () => {
    const worlds = join(REPO, 'src/ux-sim/worlds');
    const pack = Bun.YAML.parse(readFileSync(join(worlds, 'packs/machine-infra/installer-bun-pin-repro.yaml'), 'utf8'));
    expect(pack).toEqual({
      schema: 1,
      world: 'machine-infra',
      scenarios: [{ id: 'INSTALLER-BUN-PIN-REPRO', module: 'src/ux-sim/sim-world/machine-infra/installer-bun-pin-repro.ts' }],
    });
    const expectDoc = JSON.parse(readFileSync(join(worlds, 'expect/machine-infra/installer-bun-pin-repro.json'), 'utf8'));
    expect(expectDoc.entries['machine-infra/INSTALLER-BUN-PIN-REPRO']).toMatchObject({
      expect: 'red',
      redReason: 'installer ignored archive .bun-version (1.4.9 vs bun-v1.4.2) and reused mismatched PATH bun',
    });

    const parent = mkdtempSync(join(tmpdir(), 'sim-installer-bun-pin-repro-'));
    try {
      const { graphStatus, receipt } = await runSimKit({
        ref: 'machine-infra/INSTALLER-BUN-PIN-REPRO',
        seeds: [1, 2],
        engine: 'both',
        cell: 'INSTALLER-BUN-PIN-MATCH-1',
        isolate: 'inline',
        parent,
        isolationDeps: { lockParent: parent, portFree: async () => true },
        publish: () => null,
        sourceHead: null,
      });
      expect(graphStatus, JSON.stringify(receipt)).toBe('done');
      expect(receipt.verdict, JSON.stringify(receipt)).toBe('expected-red');
      expect(receipt.totals).toMatchObject({ runs: 2, pass: 0, xfail: 2, failures: 0 });
      expect(receipt.e4).toContain('INSTALLER-BUN-PIN-MATCH-1');
      expect(receipt.e4).toContain('expected-red 2');

      const summary = JSON.parse(readFileSync(receipt.runs[0]!.summaryPath, 'utf8')) as {
        scenarios: ReadonlyArray<{ engine: string; dir: string }>;
      };
      const events = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { kind?: string; data?: Record<string, unknown> });
      const baseline = events.find((event) => event.kind === 'installer-bun-pin:baseline')?.data as {
        missingCase?: { bootstrapArgs: string[] };
        mismatchCase?: { pinnedBunInstalled: boolean; wrapperUsesPathBun: boolean };
      } | undefined;
      expect(baseline?.missingCase?.bootstrapArgs).toEqual(['bun-v1.4.2']);
      expect(baseline?.mismatchCase).toMatchObject({
        pinnedBunInstalled: false,
        wrapperUsesPathBun: true,
      });
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 30_000);
});
