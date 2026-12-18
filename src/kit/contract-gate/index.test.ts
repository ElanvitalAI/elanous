import { describe, expect, test } from 'bun:test';
import { contractScenePlan, parseContractScene, runContractScenes } from './index.js';
import { coreContractScenes, loadCellDoorPolicy, parseCellDoorPolicy, type SceneRow } from '../cell-door/index.js';
import { parseGoalContract, type GoalContract } from '../goal-contract/index.js';

const reg = (rows: Record<string, SceneRow>): ReadonlyMap<string, SceneRow> => new Map(Object.entries(rows));

describe('CONTRACT-GATE-CENTRAL — the plan', () => {
  test('core-proof stdout → only «contract-scene:» lines · a malformed token throws (never a silent skip)', () => {
    expect(contractScenePlan('PASS core-proof #1: core scenes present (A-1)\ncontract-scene: A-1·supervisors/A-ONE\nnoise')).toEqual([{ cell: 'A-1', ref: 'supervisors/A-ONE' }]);
    expect(() => parseContractScene('A-1·supervisors/a-one')).toThrow(/<CELL>·<world>\/<SCENE>/u);
  });
  test('a contract\'s present core scenes are planned · absent / red / device row / edges are not', () => {
    const c = parseGoalContract({ contract: 'goal-contract@1', goal: 'X-1', sim: { device: 'supervisors', status: 'exists' },
      core: [
        { id: 'C0', claim: 'device', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/BUILD-SIM-DEVICE', status: 'new' } },
        { id: 'C1', claim: 'a', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/HAVE', status: 'exists' } },
        { id: 'C2', claim: 'b', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/MISSING', status: 'new' } },
        { id: 'C3', claim: 'c', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/RED-ROW', status: 'exists' } },
        { id: 'C4', claim: 'd', security4: 'none', proof: { kind: 'test', ref: 'src/x.test.ts', status: 'exists' } },
      ],
      edges: [{ id: 'E1', case: 'e', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/EDGE', status: 'exists' } }] });
    const contract = (c as { value: GoalContract }).value;
    const r = reg({ HAVE: { world: 'supervisors', expect: 'green' }, 'RED-ROW': { world: 'supervisors', expect: 'red' }, EDGE: { world: 'supervisors', expect: 'green' } });
    expect(coreContractScenes('X-1', contract, r, { sceneExpectGreen: true })).toEqual([{ cell: 'X-1', ref: 'supervisors/HAVE' }]);
  });
  test('the checked-in policy runs core scenes · absent block = off', () => {
    expect(loadCellDoorPolicy().runCoreScenes).toBe(true);
    expect(parseCellDoorPolicy('schema: 1\nproof_kinds: { default: [scene] }\nsecurity4: post-land\nscene_registry: x\ne4: { cli: eln, scene: s, test: t }\ndefault_world: w\nretarget: { test_proves: [core] }').runCoreScenes).toBe(false);
  });
});

describe('CONTRACT-GATE-CENTRAL — the run', () => {
  const plan = [{ cell: 'A-1', ref: 'supervisors/S-ONE' }, { cell: 'B-2', ref: 'supervisors/S-ONE' }, { cell: 'B-2', ref: 'supervisors/S-TWO' }];
  test('red and expected-red are RED · a shared scene runs once and names both cells', async () => {
    const runs: string[] = [];
    const out = await runContractScenes(plan, async (ref) => { runs.push(ref); return ref.endsWith('ONE') ? 'green' : 'expected-red'; });
    expect(runs).toEqual(['supervisors/S-ONE', 'supervisors/S-TWO']);
    expect(out.code).toBe(1);
    expect(out.green).toEqual(['A-1·supervisors/S-ONE', 'B-2·supervisors/S-ONE']);
    expect(out.lines).toContain('contract-scene-red: B-2·supervisors/S-TWO (expected-red)');
  });
  test('a run that throws is unmeasured (rc 2) — never green · red still wins', async () => {
    const thrown = await runContractScenes(plan.slice(0, 1), async () => { throw new Error('scene not registered\nstack'); });
    expect(thrown).toMatchObject({ code: 2, unmeasured: ['A-1·supervisors/S-ONE'], green: [] });
    expect(thrown.lines).toEqual(['contract-scene-unmeasured: A-1·supervisors/S-ONE scene not registered']);
    expect((await runContractScenes(plan, async (ref) => { if (ref.endsWith('ONE')) throw new Error('x'); return 'red'; })).code).toBe(1);
  });
  test('no plan = no effect (code 0 · one line)', async () => {
    expect(await runContractScenes([], async () => 'red')).toMatchObject({ code: 0, lines: ['contract-scenes: none planned — no effect'] });
  });
});
