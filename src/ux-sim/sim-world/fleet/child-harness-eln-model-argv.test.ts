// CHILD-HARNESS-ELN-MODEL-ARGV across seeds 1..5: verifies happy-path env propagation and provider-rejection refusals
// directly and through the sim-world kernel on both legacy and graph engines.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './child-harness-eln-model-argv.js';

const SEEDS = [1, 2, 3, 4, 5] as const;

describe('CHILD-HARNESS-ELN-MODEL-ARGV across seeds 1..5', () => {
  for (const seed of SEEDS) {
    test(`seed ${seed} (direct shipped modules: happy path + provider rejection)`, async () => {
      const universeRoot = mkdtempSync(join(tmpdir(), `eln-model-argv-direct-${seed}-`));
      const steps: string[] = [];
      const events: { name: string; data: Record<string, unknown> }[] = [];
      const rejections: { name: string; data: Record<string, unknown> }[] = [];
      const ctx = {
        seed,
        universeRoot,
        recorder: {
          step: (name: string) => { steps.push(name); },
          event: (name: string, data: Record<string, unknown>) => {
            (name === 'child-harness.synthetic-provider-rejection' ? rejections : events).push({ name, data });
          },
        },
      } as unknown as SimWorldScenarioContext;
      try {
        expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
        expect(steps.length).toBe(3);
        expect(events.map((e) => e.name)).toEqual(['child-harness.starts', 'child-harness.provider-rejection']);
        expect(rejections.map((e) => e.name)).toEqual(Array(3).fill('child-harness.synthetic-provider-rejection'));
        for (const [index, fixture] of [
          { name: 'unknown-model', status: 400, message: 'provider rejected unknown model' },
          { name: 'unauthorized', status: 401, message: 'provider rejected authentication' },
          { name: 'rate-limited', status: 429, message: 'provider rejected rate limit' },
        ].entries()) {
          const data = rejections[index]!.data;
          const model = `synthetic-${fixture.name}`;
          expect(data.seed).toBe(seed);
          expect(data.fixture).toBe(fixture.name);
          expect(data.status).toBe(fixture.status);
          expect(data.received).toEqual([model]);
          expect(String(data.providerError)).toContain(String(fixture.status));
          expect(String(data.providerError)).toContain(fixture.message);
          const attempts = data.attempts as { argv: string[]; model: string }[];
          expect(attempts).toHaveLength(1);
          expect(attempts[0]!.model).toBe(model);
          expect(attempts[0]!.argv.slice(-3, -1)).toEqual(['agent', '--json']);
          expect(attempts[0]!.argv.at(-1)).toStartWith('fix the widget');
          expect(attempts[0]!.argv).not.toContain('--model');
          expect(attempts[0]!.argv).not.toContain('--provider');
          expect(data.end).toBeTruthy();
          expect((data.end as { state: string }).state).toBe('budget');
        }
      } finally {
        rmSync(universeRoot, { recursive: true, force: true });
      }
    }, 30_000);

    test(`seed ${seed} (sim-world kernel, both engines)`, async () => {
      const stateRoot = mkdtempSync(join(tmpdir(), `eln-model-argv-world-${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'fleet',
          seed,
          engine: 'both',
          only: 'CHILD-HARNESS-ELN-MODEL-ARGV',
          stateRoot,
          runId: `child-harness-eln-model-argv-${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.scenarios.map((row) => [row.scenario, row.engine, row.verdict])).toEqual([
          ['CHILD-HARNESS-ELN-MODEL-ARGV', 'legacy', 'pass'],
          ['CHILD-HARNESS-ELN-MODEL-ARGV', 'graph', 'pass'],
        ]);
        expect(result.ok).toBe(true);
      } finally {
        rmSync(stateRoot, { recursive: true, force: true });
      }
    }, 60_000);
  }
});
