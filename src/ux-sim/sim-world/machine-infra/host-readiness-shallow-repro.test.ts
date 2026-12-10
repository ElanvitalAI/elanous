// HQ-REPO-SHALLOW-MIRROR-PUSH-1 — Verify origin/main shallow-source empty-mirror reproduction
// through scripts/fleet/host-readiness.sh and SimKit.
import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { runShallowMirrorProbe } from './host-readiness-shallow-repro.js';

const REPO = resolve(import.meta.dir, '../../../..');

describe('HQ-REPO-SHALLOW-MIRROR-PUSH-1 baseline reproduction', () => {
  test('real host-readiness.sh --repair reproduces BLOCKED/remote mirror main unavailable from a depth-1 clone into an empty mirror', () => {
    const dir = mkdtempSync(join(tmpdir(), 'shallow-mirror-probe-'));
    try {
      const probe = runShallowMirrorProbe(dir);
      expect(probe.shallowCommitCount).toBe('1');
      expect(probe.exitCode).toBe(1);
      expect(probe.verdict).toBe('BLOCKED');
      expect(probe.mirrorRow?.[2]).toBe('FAIL');
      expect(probe.mirrorRow?.[3]).toBe('no');
      expect(probe.mirrorRow?.[5]).toBe('remote mirror main unavailable');

      const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' });
      expect(head.status).toBe(0);
      expect(head.stdout.trim()).toMatch(/^[0-9a-f]{40}$/u);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('SimKit scene machine-infra/HOST-READINESS-SHALLOW-REPRO captures expected-red baseline across both engines', async () => {
    const worlds = join(REPO, 'src/ux-sim/worlds');
    const pack = Bun.YAML.parse(readFileSync(join(worlds, 'packs/machine-infra/host-readiness-shallow-repro.yaml'), 'utf8'));
    expect(pack).toEqual({
      schema: 1,
      world: 'machine-infra',
      scenarios: [{ id: 'HOST-READINESS-SHALLOW-REPRO', module: 'src/ux-sim/sim-world/machine-infra/host-readiness-shallow-repro.ts' }],
    });
    const expectDoc = JSON.parse(readFileSync(join(worlds, 'expect/machine-infra/host-readiness-shallow-repro.json'), 'utf8'));
    expect(expectDoc.entries['machine-infra/HOST-READINESS-SHALLOW-REPRO']).toMatchObject({
      expect: 'red',
      redReason: 'shallow source failed to populate empty mirror without shallow diagnosis',
    });

    const parent = mkdtempSync(join(tmpdir(), 'sim-host-readiness-shallow-repro-'));
    try {
      const { graphStatus, receipt } = await runSimKit({
        ref: 'machine-infra/HOST-READINESS-SHALLOW-REPRO',
        seeds: [1, 2],
        engine: 'both',
        cell: 'HQ-REPO-SHALLOW-MIRROR-PUSH-1',
        isolate: 'inline',
        parent,
        isolationDeps: { lockParent: parent, portFree: async () => true },
        publish: () => null,
        sourceHead: null,
      });
      expect(graphStatus, JSON.stringify(receipt)).toBe('done');
      expect(receipt.verdict, JSON.stringify(receipt)).toBe('expected-red');
      expect(receipt.totals).toMatchObject({ runs: 2, pass: 0, xfail: 2, failures: 0 });
      expect(receipt.e4).toContain('HQ-REPO-SHALLOW-MIRROR-PUSH-1');
      expect(receipt.e4).toContain('expected-red 2');

      const summary = JSON.parse(readFileSync(receipt.runs[0]!.summaryPath, 'utf8')) as {
        scenarios: ReadonlyArray<{ engine: string; dir: string }>;
      };
      const events = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { kind?: string; data?: Record<string, unknown> });
      const baseline = events.find((event) => event.kind === 'host-readiness-shallow:baseline')?.data;
      expect(baseline).toMatchObject({
        exitCode: 1,
        verdict: 'BLOCKED',
        shallowCommitCount: '1',
        mirrorStatus: 'FAIL',
        repaired: 'no',
        detail: 'remote mirror main unavailable',
      });
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  }, 30_000);
});
