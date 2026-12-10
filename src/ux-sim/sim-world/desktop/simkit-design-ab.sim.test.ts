// SIMKIT-DESIGN-AB-VERDICT-3 — command-path test proving processed design metric events reach the A/B verdict.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './simkit-design-ab.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const parent = mkdtempSync(join(tmpdir(), 'simkit-design-ab-verdict-3-'));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

describe('SIMKIT-DESIGN-AB-VERDICT-3: desktop/SIMKIT-DESIGN-AB-METRIC-EVENT', () => {
  test('pack and green expectation match desktop/SIMKIT-DESIGN-AB-METRIC-EVENT', () => {
    const pack = parse(
      readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/desktop/simkit-design-ab-metric-event.yaml'), 'utf8'),
    ) as { world: string; scenarios: Array<{ id: string; module: string }> };
    const expectJson = JSON.parse(
      readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/desktop/simkit-design-ab-metric-event.json'), 'utf8'),
    ) as { entries?: Record<string, { expect?: string }> };

    expect(pack.world).toBe('desktop');
    expect(pack.scenarios).toEqual([
      { id: 'SIMKIT-DESIGN-AB-METRIC-EVENT', module: 'src/ux-sim/sim-world/desktop/simkit-design-ab.ts' },
    ]);
    expect(expectJson.entries?.['desktop/SIMKIT-DESIGN-AB-METRIC-EVENT']?.expect).toBe('green');
  });

  test('scene directly invokes design-metrics and runSimKitAb entrypoints and emits verdict events', async () => {
    const universeRoot = mkdtempSync(join(parent, 'direct-'));
    const events: Array<{ name: string; data: Record<string, unknown> }> = [];
    const outcome = await simWorldScenarios[0]!.run({
      scenarioId: 'SIMKIT-DESIGN-AB-METRIC-EVENT',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: {
        event: (name: string, data: Record<string, unknown>) => events.push({ name, data }),
      },
    } as never);

    expect(outcome.ok).toBe(true);
    expect(events.find((e) => e.name === 'desktop.design-ab')?.data).toMatchObject({
      improvedVerdict: 'b-better',
      regressedVerdict: 'b-regressed',
      regressedTouchDelta: 1,
      tiedVerdict: 'tie',
    });
    expect(events.find((e) => e.name === SIMKIT_METRIC_EVENT)?.data).toMatchObject({
      calls: 3,
      completed: 3,
      hints: 0,
      tasks: 3,
    });
  });

  test('runSimKit command path executes desktop/SIMKIT-DESIGN-AB-METRIC-EVENT across seeds and both engines', async () => {
    const result = await runSimKit({
      ref: 'desktop/SIMKIT-DESIGN-AB-METRIC-EVENT',
      seeds: [1, 2],
      engine: 'both',
      isolate: 'inline',
      parent,
      publish: () => null,
      sourceHead: null,
    });

    expect(result.graphStatus).toBe('done');
    expect(result.receipt.scenes).toEqual(['SIMKIT-DESIGN-AB-METRIC-EVENT']);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
    expect(result.receipt.runs.every((run) => run.ok && run.verdicts.legacy === 'pass' && run.verdicts.graph === 'pass')).toBe(true);
  }, 60_000);
});
