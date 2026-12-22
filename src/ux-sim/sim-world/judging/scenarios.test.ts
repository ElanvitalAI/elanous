// SIM-WORLD-JUDGING verification: pack & expect registration + J1~J10 passing across seeds 1..5
// on both engines (legacy & graph) through the real sim-world kernel, plus explicit failure paths
// and J10 YAML-only TTL mutation diff.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseSimWorldExpectTable } from '../expect.js';
import { isReservedSimWorldId, runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './scenarios.js';

const REPO = resolve(import.meta.dir, '../../../..');
const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('SIM-WORLD-JUDGING pack registration & J1~J10 across seeds 1..5', () => {
  test('judging pack YAML and expect/judging.json declare J1~J10 as green', () => {
    expect(isReservedSimWorldId('judging')).toBe(true);
    const pack = parseYaml(readFileSync(join(REPO, 'src/ux-sim/worlds/sim-world-judging.yaml'), 'utf8')) as {
      schema: number;
      world: string;
      scenarios: Array<{ id: string; module: string }>;
    };
    expect(pack.schema).toBe(1);
    expect(pack.world).toBe('judging');
    const requiredIds = ['J1', 'J2', 'J3', 'J4', 'J5', 'J6', 'J7', 'J8', 'J9', 'J10', 'J-GOAL-SPEC-CORRECTION', 'J-JUD-GREEN-CREDENTIAL', 'J-QA-SIGN-REFUSED-AGG', 'JUD-RETIRED-SECURITY4-SIGN-ROUTE'];
    const packIds = pack.scenarios.map((s) => s.id);
    expect(packIds.filter((id) => requiredIds.includes(id))).toEqual(requiredIds);
    expect(new Set(packIds).size).toBe(packIds.length);
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['J1', 'J2', 'J3', 'J4', 'J5', 'J6', 'J7', 'J8', 'J9', 'J10']);

    const table = parseSimWorldExpectTable(readFileSync(join(REPO, 'src/ux-sim/worlds/expect/judging.json'), 'utf8'));
    expect(Object.entries(table.entries).map(([k, v]) => `${k}=${v.expect}`)).toEqual(
      pack.scenarios.map((s) => `judging/${s.id}=green`),
    );
  });

  test('runSimWorld(judging) passes J1~J10 across seeds 1..5 on both engines with 0 regressions and records J10 YAML behavior delta', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'sim-world-judging-test-'));
    tmpDirs.push(stateRoot);
    const packsDir = join(REPO, 'src/ux-sim/worlds');
    const expectFile = join(packsDir, 'sim-world-expect.json');

    for (const seed of [1, 2, 3, 4, 5]) {
      const summary = await runSimWorlds({
        worldId: 'judging',
        seed,
        engine: 'both',
        only: null,
        expectBaseFile: null,
        runId: `judging-s${seed}`,
        stateRoot,
        packRoot: packsDir,
        expectFile,
        isolate: 'inline',
      });
      const failed = summary.scenarios.filter((s) => s.verdict !== 'pass');
      expect(summary.ok, JSON.stringify(failed)).toBe(true);
      const pack = parseYaml(readFileSync(join(packsDir, 'sim-world-judging.yaml'), 'utf8')) as { scenarios: Array<{ id: string }> };
      expect(summary.counts.pass).toBe(pack.scenarios.length * 2);
      expect(summary.scenarios.map((s) => `${s.scenario}@${s.engine}`).sort()).toEqual(
        pack.scenarios.flatMap((s) => [`${s.id}@legacy`, `${s.id}@graph`]).sort(),
      );
      expect(summary.counts.regression).toBe(0);
      expect(summary.counts['infra-error']).toBe(0);
      expect(summary.scenarios.every((s) => s.verdict === 'pass')).toBe(true);
    }

    // Verify J10 recorded explicit before/after YAML mutation delta (ttl_min 120 -> 180, 0 TS changes).
    const j10Events = readFileSync(join(stateRoot, 'sim-world', 'judging-s1', 'J10@legacy', 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { kind: string; data?: Record<string, unknown> });
    const mutation = j10Events.find((e) => e.kind === 'judging:hold-policy-mutation');
    expect(mutation?.data).toMatchObject({
      ok: true,
      actual: {
        baseline: '2026-12-01T02:00:00.000Z',
        extended: '2026-12-01T03:00:00.000Z',
        baselineStateAt150m: 'expired',
        extendedStateAt150m: 'active',
      },
    });

    // Verify required failure paths recorded in J4 (non-security FAIL non-blocking, security-4 FAIL binding) and J8 (20m stall -> 1 wake + recovery).
    const j4Events = readFileSync(join(stateRoot, 'sim-world', 'judging-s1', 'J4@legacy', 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { kind: string; data?: Record<string, unknown> });
    expect(j4Events.find((e) => e.kind === 'judging:terra-land')?.data).toMatchObject({
      ok: true,
      actual: [{ action: 'land', cls: null }, { action: 'wait', cls: 'review-required' }, { action: 'land', cls: null }],
    });

    const j8Events = readFileSync(join(stateRoot, 'sim-world', 'judging-s1', 'J8@legacy', 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { kind: string; data?: Record<string, unknown> });
    expect(j8Events.find((e) => e.kind === 'judging:butler-stall-recovery')?.data).toMatchObject({
      ok: true,
      actual: {
        stalledFlags: ['tick-stale', 'false-green'],
        wakeActions: ['refire:judge-butler'],
        recoveredFlags: [],
        recoveredWakeCount: 0,
      },
    });
  }, 120_000); // 출처: 내부 문서 `JUDGE-LOAD-REDUCTION` §0e (5 seeds x 2 engines)
});
