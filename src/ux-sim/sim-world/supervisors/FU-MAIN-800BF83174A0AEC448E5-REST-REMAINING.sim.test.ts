import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './FU-MAIN-800BF83174A0AEC448E5-REST-REMAINING.js';

test('registered scene verifies self-orchestrate provider wiring and rejects duplicate condition answers', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-main-800bf831-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/FU-MAIN-800BF83174A0AEC448E5-REST-REMAINING',
      seeds: [1], isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    expect(receipt.scenes).toEqual(['FU-MAIN-800BF83174A0AEC448E5-REST-REMAINING']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');

    const indexSource = readFileSync(resolve(import.meta.dir, '../../../index.ts'), 'utf8');
    const brokenIndex = indexSource.replace(
      /effectiveFallbackChain\(launchPolicy\.llm\?\.fallbackChain,\s*launchPolicy\.llm\?\.provider\)/u,
      'effectiveFallbackChain(launchPolicy.llm?.fallbackChain)',
    );
    const recorder = createSimWorldRecorder({
      dir: parent,
      world: 'supervisors',
      scenario: 'FU-MAIN-800BF83174A0AEC448E5-REST-REMAINING',
      engine: 'legacy',
      seed: 1,
    });
    const brokenCtx: SimWorldScenarioContext = {
      world: 'supervisors',
      scenarioId: 'FU-MAIN-800BF83174A0AEC448E5-REST-REMAINING',
      engine: 'legacy',
      seed: 1,
      universeRoot: parent,
      random: () => 0,
      device: () => { throw new Error('no device'); },
      readProduct: (path) => (path === 'src/index.ts' ? brokenIndex : readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8')),
      recorder,
    };
    await expect(simWorldScenarios[0]!.run(brokenCtx)).rejects.toThrow(
      'both self-orchestrate launch checks must pass launchPolicy.llm?.provider',
    );
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);
