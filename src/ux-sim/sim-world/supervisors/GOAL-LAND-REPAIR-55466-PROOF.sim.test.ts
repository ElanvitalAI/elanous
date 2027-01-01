import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { loadSimWorldPack, runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const id = 'SCENE-TOOL-ROUTED-BEFORE-RUN';

test('scene routing and landing repair proof runs through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-55466-'));
  try {
    const { graphStatus, receipt } = await runSimKit({ ref: 'supervisors/GOAL-LAND-REPAIR-55466-PROOF', seeds: [1], isolate: 'inline', parent, publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect({ graphStatus, verdict: receipt.verdict }).toEqual({ graphStatus: 'done', verdict: 'green' });
    expect(receipt.scenes).toEqual(['GOAL-LAND-REPAIR-55466-PROOF']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);

test('the registered contract exercises all three proofs on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scene-tool-contract-'));
  try {
    expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.filter(row => row.id === id)).toHaveLength(1);
    for (const engine of ['legacy', 'graph'] as const) {
      const result = await runSimWorldPackInProcess({
        world: 'supervisors', seed: 1, engine, only: id, runDir: join(root, engine),
        packRoot: SIM_WORLD_PACK_ROOT,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/scene-tool-routed-before-run.json'),
        expectBaseFile: null,
      });
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0]).toMatchObject({ scenario: id, actual: 'pass', verdict: 'pass', diffFirstLine: null });
      const events = readFileSync(join(result.rows[0]!.dir, 'events.jsonl'), 'utf8');
      const proofs = events.trim().split('\n').map(line => JSON.parse(line)).filter(event => event.kind === 'scene-tool-contract-proof');
      expect(proofs.map(event => event.data.name)).toEqual(['readiness-placement', 'missing-before-import', 'synthetic-dispatch']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
