import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('ORG-FROM-REGISTRY passes on both SimKit engines with isolated registries', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-org-from-registry-'));
  try {
    const report = await runSimKit({
      ref: 'fed-org/org-from-registry', seeds: [1], isolate: 'inline', parent,
      // The CLI reads only files; no socket is opened by the scene or its children.
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    expect(report.receipt.runs.filter(run => !run.ok)).toEqual([]);
    expect(report.graphStatus).toBe('done');
    expect(report.receipt.scenes).toEqual(['ORG-FROM-REGISTRY']);
    expect(report.receipt.verdict).toBe('green');
    expect(report.receipt.runs[0]?.verdicts).toEqual({ legacy: 'pass', graph: 'pass' });
    expect(report.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
