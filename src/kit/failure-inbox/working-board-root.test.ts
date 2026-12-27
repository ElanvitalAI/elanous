import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, promoteRepeatFailures, recordFailure, sweepFailures } from './index.js';
import { readLedger } from '../fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';
import { parseLandTrainPolicy } from '../../land-graph/train/plan.js';
import { proofOnly } from '../../land-graph/train/proof-only.js';

const dirs: string[] = [];
const makeRoot = () => {
  const dir = mkdtempSync(join(tmpdir(), 'failure-inbox-board-'));
  dirs.push(dir);
  const cdir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', dir);
  mkdirSync(cdir, { recursive: true });
  return { dir, cdir };
};

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const TEST_REF = 'src/ux-sim/sim-world/supervisors/goal-guardian-spot-oscillation-proof.test.ts > GOAL-GUARDIAN-SPOT-OSCILLATION-PROOF warms once and drains in steps';

describe('failure-inbox workingBoard root isolation', () => {
  test('dispatch and promoteRepeatFailures read root/release/current-board.json instead of live host board', async () => {
    const { dir, cdir } = makeRoot();
    mkdirSync(join(dir, 'release'), { recursive: true });
    writeFileSync(join(dir, 'release', 'current-board.json'), JSON.stringify({
      current: '0.4.25', previous: '0.4.24', flippedAt: '2026-12-21T00:00:00.000Z', by: 'test', cause: 'pin', seq: 1,
    }));
    const at = Date.parse('2026-12-21T12:00:00.000Z');
    const goalId = 'FU-MAIN-BOARD-ROOT-TEST';
    recordFailure(TEST_REF, { kind: 'test', ref: TEST_REF, goalId, by: 'RECOVERY' }, dir, at);

    const dispatchVersions: string[] = [];
    await sweepFailures(dir, at, { brain: async () => 'P0 medium STRUCTURAL', register: (v) => { dispatchVersions.push(v); } });
    // Repeat sweep must stay idempotent and not re-register a second goal or duplicate row.
    await sweepFailures(dir, at + 1_000, { brain: async () => 'P0 medium STRUCTURAL', register: (v) => { dispatchVersions.push(v); } });

    expect(dispatchVersions).toEqual(['0.4.25']);
    expect(readLedger({ dir: cdir }).goals[goalId]?.version).toBe('0.4.25');

    // Repeat failure enough times to trigger structural promotion and verify its board also uses root.
    const repeatRef = 'src/kit/failure-inbox/working-board-root.test.ts > repeated failure';
    for (let i = 0; i < 4; i++) {
      recordFailure(repeatRef, { kind: 'test', ref: repeatRef, evidence: 'repeated assertion failure', by: 'RECOVERY' }, dir, at + 2_000 + i * 100);
    }
    const structVersions: string[] = [];
    const promoted = promoteRepeatFailures(dir, at + 3_000, (v) => { structVersions.push(v); });
    const promotedAgain = promoteRepeatFailures(dir, at + 4_000, (v) => { structVersions.push(v); });

    expect(promoted.length).toBe(1);
    expect(promotedAgain).toEqual([]);
    expect(structVersions).toEqual(['0.4.25']);
    expect(failures(dir).length).toBe(2);
  });

  test('corrupt or absent root/release/current-board.json falls back cleanly to a valid x.y.z board', async () => {
    for (const mode of ['corrupt', 'absent'] as const) {
      const { dir, cdir } = makeRoot();
      if (mode === 'corrupt') {
        mkdirSync(join(dir, 'release'), { recursive: true });
        writeFileSync(join(dir, 'release', 'current-board.json'), '{broken json');
      }
      const at = Date.parse('2026-12-21T12:00:00.000Z');
      const goalId = `FU-MAIN-FALLBACK-${mode.toUpperCase()}`;
      recordFailure(TEST_REF, { kind: 'test', ref: TEST_REF, goalId, by: 'RECOVERY' }, dir, at);
      const registered: string[] = [];
      await sweepFailures(dir, at, { brain: async () => 'P0 medium STRUCTURAL', register: (v) => { registered.push(v); } });

      expect(registered.length).toBe(1);
      expect(registered[0]).toMatch(/^\d+\.\d+\.\d+$/);
      expect(readLedger({ dir: cdir }).goals[goalId]?.version).toBe(registered[0]);
    }
  });

  test('proofOnly refuses PR #56388 with src/ux-sim/ only and accepts it with src/kit/failure-inbox/index.ts', () => {
    const policy = parseLandTrainPolicy(readFileSync('graphs/policies/land-train.yaml', 'utf8'));
    const facts = {
      ...policy.proofOnly!,
      kinds: policy.systemLands!.kinds,
      body: '칸: JUDGE-UP-SCENE-RED-0-4-25',
      names: ['JUDGE-UP-SCENE-RED-0-4-25'],
      cells: [{ id: 'JUDGE-UP-SCENE-RED-0-4-25', kind: 'code', owner: 'OP' }],
    };
    const oldFiles = [
      { path: 'src/ux-sim/sim-world/ops/fu-main-356e3f7b0a8a3c19de7c.ts', removed: '1' },
      { path: 'src/ux-sim/sim-world/supervisors/judge-up-scene-red-0-4-25.ts', removed: '0' },
      { path: 'src/ux-sim/worlds/expect/supervisors/judge-up-scene-red-0-4-25.json', removed: '0' },
      { path: 'src/ux-sim/worlds/packs/supervisors/judge-up-scene-red-0-4-25.yaml', removed: '0' },
    ];
    const before = proofOnly(oldFiles, facts);
    expect(before).toEqual({
      cell: 'JUDGE-UP-SCENE-RED-0-4-25',
      owner: 'OP',
      reason: 'proof only: JUDGE-UP-SCENE-RED-0-4-25 asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.',
    });

    const after = proofOnly([...oldFiles, { path: 'src/kit/failure-inbox/index.ts', removed: '3' }], facts);
    expect(after).toBeNull();
  });
});
