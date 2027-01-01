import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { runSimKit } from './simkit/run.js';

test('TC-MAIL-491778 exposes missing measured repair on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tc-mail-491778-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'tc-mail-491778', worldId: 'supervisors', only: 'TC-MAIL-491778', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'fail', 'xfail', 'reply lacks measured throughput'], ['graph', 'fail', 'xfail', 'reply lacks measured throughput'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('SimKit resolves the registered TC-MAIL-491778 pack on both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'tc-mail-491778-kit-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/TC-MAIL-491778', seeds: [1], engine: 'both', isolate: 'inline', parent,
      cell: 'SCENE-AUTHOR-E639F387DA9F2256B5FE900B', publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(graphStatus).toBe('done');
    expect(receipt.scenes).toEqual(['TC-MAIL-491778']);
    expect(receipt.runs.map(({ verdicts, firstDiff }) => ({ verdicts, firstDiff }))).toEqual([
      { verdicts: { legacy: 'xfail', graph: 'xfail' }, firstDiff: 'Expected a reply reporting measured throughput; received a reply without land_per_hour.' },
    ]);
    expect(receipt.verdict).toBe('expected-red');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
