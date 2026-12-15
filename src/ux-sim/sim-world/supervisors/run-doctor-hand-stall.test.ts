import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import * as stallScene from './run-doctor-hand-stall.js';

const { simWorldScenarios } = stallScene;

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD supervisors · RUN-DOCTOR-HAND-STALL-OWNER', () => {
  test('scene is registered via per-supervisor shard files', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-RUN-DOCTOR-HAND-STALL']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some((s) => s.id === 'SUP-RUN-DOCTOR-HAND-STALL')).toBe(true);
    const table = readSimWorldExpectTable(EXPECT_PATH);
    expect(table.entries['supervisors/SUP-RUN-DOCTOR-HAND-STALL']?.expect).toBe('green');
  });

  test('main stale-build owner handles an MBP screen without a decision card', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sim-rd-stale-owner-'));
    try {
      const result = await runSimWorlds({
        worldId: 'supervisors', only: 'SUP-RUN-DOCTOR-HAND-STALL', engine: 'both', seed: 1,
        stateRoot: root, runId: 'sim-rd-stale-owner', expectBaseFile: null, isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
      for (const row of result.scenarios) {
        const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').split('\n')
          .filter(Boolean).map(line => JSON.parse(line));
        expect(events.filter(event => event.kind === 'stale-build-main-check')).toMatchObject([{
          kind: 'stale-build-main-check',
          data: {
            cell: 'MBP-HAND-STALE-BUILD-AUTOHEAL-1',
            mainSha: execFileSync('git', ['rev-parse', 'origin/main'], { encoding: 'utf8' }).trim(),
            owner: 'src/loop-agent/bodies/run-doctor.ts',
            restartDelegate: 'src/loop-agent/v3/tab-health-kind.ts',
            parentDoneWhen: 'unverified: install update and MBP rail ledger not observed',
            restarts: ['HAND-12:mbp:w3:p1'],
            actions: ['restart-hand:HAND-12:true'],
            decisionCards: [],
          },
        }]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test('main query pins source reads, records changing SHA, and rejects a changed restart delegate', () => {
    const recordStaleBuildMainCheck: typeof stallScene.recordStaleBuildMainCheck | undefined = stallScene.recordStaleBuildMainCheck;
    expect(typeof recordStaleBuildMainCheck).toBe('function');
    if (!recordStaleBuildMainCheck) return;
    const owner = 'src/loop-agent/bodies/run-doctor.ts';
    const delegate = 'src/loop-agent/v3/tab-health-kind.ts';
    const show = (path: string) => execFileSync('git', ['show', `origin/main:${path}`], { encoding: 'utf8' });
    const sources: Record<string, string> = { [owner]: show(owner), [delegate]: show(delegate) };
    const events: Array<Readonly<Record<string, unknown>>> = [];
    const queries: string[][] = [];
    let sha = 'a'.repeat(40);
    const read = (args: string[]): string => {
      queries.push(args);
      if (args[0] === 'rev-parse') return sha;
      const prefix = `${sha}:`;
      if (args[0] !== 'show' || !args[1]?.startsWith(prefix)) throw new Error('source not pinned to resolved SHA');
      const source = sources[args[1].slice(prefix.length)];
      if (source === undefined) throw new Error('unexpected source');
      return source;
    };
    recordStaleBuildMainCheck(event => events.push(event), read);
    sha = 'b'.repeat(40);
    recordStaleBuildMainCheck(event => events.push(event), read);
    expect(events.map(event => event.mainSha)).toEqual(['a'.repeat(40), 'b'.repeat(40)]);
    expect(events.map(event => event.restartDelegate)).toEqual([delegate, delegate]);
    expect(queries).toContainEqual(['show', `${sha}:${delegate}`]);
    sources[owner] = sources[owner]!.replace("import('../v3/tab-health-kind.js')", "import('../v3/wrong-kind.js')");
    expect(() => recordStaleBuildMainCheck(event => events.push(event), read)).toThrow('unexpected restart delegate: src/loop-agent/v3/wrong-kind.ts');
    expect(events).toHaveLength(2);
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} · both engines (legacy + graph) pass`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-rd-hand-stall-s${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'supervisors',
          only: 'SUP-RUN-DOCTOR-HAND-STALL',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `sim-rd-hand-stall-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok).toBe(true);
        expect(result.scenarios).toHaveLength(2);
        for (const row of result.scenarios) {
          expect(row).toMatchObject({ scenario: 'SUP-RUN-DOCTOR-HAND-STALL', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 60_000); // 출처: #41657 scene · 2 engines in-process — bun 기본 5초는 부하 호스트에서 6~24초 실측(gcp1 load 110+ · seed 1 = 콜드 import)
  }
});
