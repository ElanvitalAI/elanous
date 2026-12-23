import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { appTryChangeProof, simWorldScenarios } from './APP-TRY-CHANGE.js';
import type { SimWorldScenarioContext } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/APP-TRY-CHANGE.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/APP-TRY-CHANGE.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('APP-TRY-CHANGE sim-world conformance', () => {
  for (const scenario of simWorldScenarios) {
    test(scenario.title, async () => {
      const universeRoot = mkdtempSync(join(tmpdir(), 'app-try-change-scene-'));
      temps.push(universeRoot);
      try {
        const context = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
        expect(await scenario.run(context)).toEqual({ ok: true });
      } finally { rmSync(universeRoot, { recursive: true, force: true }); }
    }, 60_000);
  }

  for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (5-seed sim requirement)
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-mem-try-change-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'APP-TRY-CHANGE',
        seed,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows.filter(row => row.actual !== 'pass').map(row => [row.engine, row.diffFirstLine])).toEqual([]);
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    });
  }

  test('the disabling mutation (drift comparison off) makes the proof RED through the simulator verdict path', async () => {
    const root = mkdtempSync(join(tmpdir(), 'app-try-change-mutation-'));
    const runDir = mkdtempSync(join(tmpdir(), 'sim-mem-try-change-mut-'));
    temps.push(root, runDir);
    const { seen, expected } = await appTryChangeProof(root, true);
    expect(JSON.stringify(seen)).not.toBe(JSON.stringify(expected));
    // the drifted apply no longer refuses: it silently overwrites and commits before any explicit choice
    expect(seen.drift.apply[0]).toBe('ok');
    expect(expected.drift.apply[0]).toBe('drift-detected');
    expect(seen.drift.refusal.commits).toBe(1);
    expect(expected.drift.refusal.commits).toBe(0);
    expect(seen.drift.refusal.status).toBe('applied');
    expect(expected.drift.refusal.status).toBe('drift-detected');
    // the rebase step can no longer run: the session was already (silently) applied
    expect(seen.rebase.apply[0]).toBe('already-resolved');

    const prev = process.env.SIM_APP_TRY_CHANGE_MUTATE;
    process.env.SIM_APP_TRY_CHANGE_MUTATE = '1';
    try {
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'APP-TRY-CHANGE',
        seed: 1,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:fail:regression',
        'graph:fail:regression',
      ]);
    } finally {
      if (prev === undefined) delete process.env.SIM_APP_TRY_CHANGE_MUTATE;
      else process.env.SIM_APP_TRY_CHANGE_MUTATE = prev;
    }
  }, 60_000);

  test('APP-TRY-CHANGE is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('APP-TRY-CHANGE');
    const expectJson = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as {
      entries?: Record<string, { expect?: string }>;
    };
    expect(expectJson.entries?.['supervisors/APP-TRY-CHANGE']?.expect).toBe('green');
  });
});
