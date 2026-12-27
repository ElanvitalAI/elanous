import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSimWorldRecorder } from '../recorder.js';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './coevo-demo-azure-3x.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the SimKit scene desktop/COEVO-DEMO-REHEARSAL-AZURE-3X is green', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'coevo-azure-3x-'));
  try {
    const result = await runSimKit({
      ref: 'desktop/COEVO-DEMO-REHEARSAL-AZURE-3X', seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['COEVO-DEMO-REHEARSAL-AZURE-3X']);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);

test('mutation: disabling the secret-frame RED gate makes the scene fail', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coevo-azure-3x-mut-'));
  try {
    const srcPath = resolve(import.meta.dir, '../../../rtcu/coevo-demo-rehearsal.ts');
    const source = readFileSync(srcPath, 'utf8');
    const mutant = source
      .replace("'../../graphs/policies/coevo-demo-rehearsal.yaml'", JSON.stringify(resolve(import.meta.dir, '../../../../graphs/policies/coevo-demo-rehearsal.yaml')))
      .replace("from './cross-os-one-mac.js'", `from ${JSON.stringify(resolve(import.meta.dir, '../../../rtcu/cross-os-one-mac.js'))}`)
      .replace("from './output-first-card.js'", `from ${JSON.stringify(resolve(import.meta.dir, '../../../rtcu/output-first-card.js'))}`)
      .replace('if (replay.captureBlocked)', 'if (false)');
    expect(mutant).not.toBe(source);
    const file = join(root, 'mutant.ts');
    writeFileSync(file, mutant);
    const { runCoevoAzureRehearsal } = await import(pathToFileURL(file).href);
    const ctx: SimWorldScenarioContext = {
      universeRoot: root, scenarioId: 'COEVO-DEMO-REHEARSAL-AZURE-3X', world: 'desktop', engine: 'legacy', seed: 1,
      random: () => 0, device: () => { throw Error('No physical device'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: createSimWorldRecorder({ dir: root, world: 'desktop', scenario: 'COEVO-DEMO-REHEARSAL-AZURE-3X', engine: 'legacy', seed: 1 }),
    };
    const res = await (simWorldScenarios[0]!.run as (c: SimWorldScenarioContext, r: typeof runCoevoAzureRehearsal) => Promise<{ ok: boolean }>)(ctx, runCoevoAzureRehearsal);
    expect(res.ok).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
