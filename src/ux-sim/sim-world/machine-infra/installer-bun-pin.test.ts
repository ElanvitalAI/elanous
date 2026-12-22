// INSTALLER-BUN-PIN-MATCH-1 — Verify the sourceable installer .bun-version pinning contract
// under temporary HOME and PREFIX with the network boundary (curl) replaced by a local bootstrap fixture.
import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { runInstallerPinProbe } from './installer-bun-pin-repro.js';

const REPO = resolve(import.meta.dir, '../../../..');

describe('INSTALLER-BUN-PIN-MATCH-1 source archive pinning', () => {
  test('real installer uses archive .bun-version and replaces mismatched PATH bun', () => {
    const root = mkdtempSync(join(tmpdir(), 'installer-bun-pin-repro-'));
    try {
      const missingCase = runInstallerPinProbe(join(root, 'missing-bun'), { archivePin: '1.4.9' });
      expect(missingCase.status, missingCase.stderr).toBe(0);
      expect(missingCase.curlCalls).toEqual(['-fsSL https://bun.sh/install']);
      expect(missingCase.bootstrapArgs).toEqual(['bun-v1.4.9']);
      expect(missingCase.pinnedBunInstalled).toBe(true);
      expect(missingCase.wrapperText).toContain('/home/.bun/bin/bun');

      const mismatchCase = runInstallerPinProbe(join(root, 'mismatch-bun'), {
        archivePin: '1.4.2',
        existingPathBunVersion: '1.4.5',
      });
      expect(mismatchCase.status, mismatchCase.stderr).toBe(0);
      expect(mismatchCase.curlCalls).toEqual(['-fsSL https://bun.sh/install']);
      expect(mismatchCase.bootstrapArgs).toEqual(['bun-v1.4.2']);
      expect(mismatchCase.pinnedBunInstalled).toBe(true);
      expect(mismatchCase.wrapperText).not.toContain('path-bun-bin/bun');
      expect(mismatchCase.wrapperText).toContain('/home/.bun/bin/bun');
      expect(mismatchCase.stderr).toContain('warning: PATH bun does not match archive pin 1.4.2');

      const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' });
      expect(head.status).toBe(0);
      expect(head.stdout.trim()).toMatch(/^[0-9a-f]{40}$/u);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('SimKit scene machine-infra/INSTALLER-BUN-PIN-REPRO verifies pinning across both engines', async () => {
    const worlds = join(REPO, 'src/ux-sim/worlds');
    const pack = Bun.YAML.parse(readFileSync(join(worlds, 'packs/machine-infra/installer-bun-pin-repro.yaml'), 'utf8'));
    expect(pack).toEqual({
      schema: 1,
      world: 'machine-infra',
      scenarios: [{ id: 'INSTALLER-BUN-PIN-REPRO', module: 'src/ux-sim/sim-world/machine-infra/installer-bun-pin-repro.ts' }],
    });
    const expectDoc = JSON.parse(readFileSync(join(worlds, 'expect/machine-infra/installer-bun-pin-repro.json'), 'utf8'));
    expect(expectDoc.entries['machine-infra/INSTALLER-BUN-PIN-REPRO']).toMatchObject({
      expect: 'green',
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
      expect(receipt.verdict, JSON.stringify(receipt)).toBe('green');
      expect(receipt.totals).toMatchObject({ runs: 2, pass: 2, xfail: 0, failures: 0 });
      expect(receipt.e4).toContain('INSTALLER-BUN-PIN-MATCH-1');
      expect(receipt.e4).toContain('pass 2');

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
      expect(baseline?.missingCase?.bootstrapArgs).toEqual(['bun-v1.4.9']);
      expect(baseline?.mismatchCase).toMatchObject({
        pinnedBunInstalled: true,
        wrapperUsesPathBun: false,
      });
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 30_000);
});
