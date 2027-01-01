import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { runSimKit } from './simkit/run.js';

test('TC-MAIL-481421 synthetic request reaches TC intake on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tc-mail-481421-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'tc-mail-481421', worldId: 'supervisors', only: 'TC-MAIL-481421', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('SimKit resolves the registered pack for both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'tc-mail-481421-kit-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/TC-MAIL-481421', seeds: [1], engine: 'both', isolate: 'inline', parent,
      cell: 'SCENE-AUTHOR-0F59C25A8CADD01CE14613DA', publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(graphStatus).toBe('done');
    expect(receipt.scenes).toEqual(['TC-MAIL-481421']);
    expect(receipt.runs.map(({ verdicts, firstDiff }) => ({ verdicts, firstDiff }))).toEqual([
      { verdicts: { legacy: 'pass', graph: 'pass' }, firstDiff: null },
    ]);
    expect(receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
