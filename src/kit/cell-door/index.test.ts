import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { parse } from 'yaml';
import { parseGoalContract } from '../goal-contract/index.js';
import { cellCheckRefusal, contractSceneGaps, retargetCell, loadCellDoorPolicy, parseCellDoorPolicy, planCellNew, proofGaps, registerCellCommands, sceneRegistry, type SceneRow } from './index.js';

const policy = loadCellDoorPolicy();
const reg = (rows: Record<string, SceneRow>): ReadonlyMap<string, SceneRow> => new Map(Object.entries(rows));

describe('cell door policy', () => {
  test('the checked-in policy parses · synthetic counts green · security 4 is post-land', () => {
    expect(policy.syntheticCountsGreen).toBe(true);
    expect(policy.security4).toBe('post-land');
    expect(policy.proofKinds.default).toContain('new-scene');
  });
  test('a malformed policy throws (never opens the door)', () => {
    expect(() => parseCellDoorPolicy('schema: 1\nproof_kinds: { default: [scene, bogus] }')).toThrow(/proof_kinds.default/);
    expect(() => parseCellDoorPolicy('schema: 2')).toThrow(/schema 1/);
  });
});

describe('eln work cell new — plan', () => {
  test('a claim without --proof plans the cell\'s own scene · E4 = sim run of that scene', () => {
    const plan = planCellNew({ id: 'DOOR-DEMO', claims: ['a refusal names the missing scene'], edges: ['an empty contract'], world: 'supervisors' }, policy, reg({}));
    expect(plan.newScenes).toEqual(['supervisors/DOOR-DEMO']);
    expect(plan.contract.core[0]!.proof).toEqual({ kind: 'sim', ref: 'supervisors/DOOR-DEMO', status: 'new' });
    expect(plan.e4).toEqual({ universe: 'sim', command: 'eln sim run supervisors/DOOR-DEMO --cell DOOR-DEMO' });
    expect(plan.doneCriterion).toContain('완료 경계 증거 명령: eln sim run supervisors/DOOR-DEMO --cell DOOR-DEMO');
    expect(parseGoalContract(plan.contract)).toHaveProperty('value');
  });
  test('scene: must be registered · new-scene: must not exist (each points at the other)', () => {
    expect(() => planCellNew({ id: 'X-1', claims: ['c'], edges: ['e'], proofs: ['scene:supervisors/NOPE'] }, policy, reg({}))).toThrow(/new-scene:supervisors\/NOPE/);
    expect(() => planCellNew({ id: 'X-1', claims: ['c'], edges: ['e'], proofs: ['new-scene:supervisors/HAVE'] }, policy, reg({ HAVE: { world: 'supervisors', expect: 'green' } }))).toThrow(/scene:supervisors\/HAVE/);
  });
  test('no --edge is refused — a contract without edges never settles', () => {
    expect(() => planCellNew({ id: 'X-4', claims: ['c'] }, policy, reg({}))).toThrow(/at least one --edge/);
  });
  test('the policy\'s proof kinds per cell class are enforced', () => {
    expect(() => planCellNew({ id: 'X-2', claims: ['c'], edges: ['e'], proofs: ['new-scene'], dispatchKind: 'decision' }, policy, reg({}))).toThrow(/not allowed for a decision cell/);
  });
  test('a test-proved claim gets bun test as E4 · its edge still owes the cell\'s scene', () => {
    const plan = planCellNew({ id: 'X-3', claims: ['c'], edges: ['e'], proofs: ['test:src/kit/cell-door/index.test.ts'] }, policy, reg({}));
    expect(plan.newScenes).toEqual(['supervisors/X-3']);
    expect(plan.e4).toEqual({ universe: 'test', command: 'bun test src/kit/cell-door/index.test.ts' });
  });
});

describe('gaps — the scene must be on the PR head and green', () => {
  const contract = planCellNew({ id: 'GAP-DEMO', claims: ['a', 'b'], edges: ['e'], proofs: ['new-scene:supervisors/GAP-A', 'scene:ops/GAP-B'] }, policy, reg({ 'GAP-B': { world: 'ops', expect: 'green' } })).contract;
  test('unregistered · red · wrong-world are named, by scene id', () => {
    expect(contractSceneGaps(contract, reg({ 'GAP-B': { world: 'ops', expect: 'green' } }), policy)).toEqual([{ ref: 'supervisors/GAP-A', why: 'unregistered' }]);
    expect(contractSceneGaps(contract, reg({ 'GAP-A': { world: 'supervisors', expect: 'red' }, 'GAP-B': { world: 'ops', expect: 'green' } }), policy)).toEqual([{ ref: 'supervisors/GAP-A', why: 'red' }]);
    expect(contractSceneGaps(contract, reg({ 'GAP-A': { world: 'worker', expect: 'green' }, 'GAP-B': { world: 'ops', expect: 'green' } }), policy)).toEqual([{ ref: 'supervisors/GAP-A', why: 'wrong-world' }]);
    expect(contractSceneGaps(contract, reg({ 'GAP-A': { world: 'supervisors', expect: 'green' }, 'GAP-B': { world: 'ops', expect: 'green' } }), policy)).toEqual([]);
  });
  test('the refusal names each scene and the missing E4 · pass = null', () => {
    const line = cellCheckRefusal('GAP-DEMO', [{ ref: 'supervisors/GAP-A', why: 'unregistered' }], true)!;
    expect(line).toContain('supervisors/GAP-A');
    expect(line).toContain('no E4 proof command');
    expect(cellCheckRefusal('GAP-DEMO', [], false)).toBeNull();
  });
  test('proof-gaps groups open contract cells by owner (green/done and contract-less cells skipped)', () => {
    const items = [
      { id: 'A', owner: 'TC', status: 'yellow', contract, doneProof: { universe: 'sim', command: 'eln sim run supervisors/GAP-A --cell A' } },
      { id: 'B', owner: 'TC/sub', status: 'yellow', contract },
      { id: 'C', owner: 'UX', status: 'green', contract },
      { id: 'D', owner: 'UX', status: 'yellow' },
    ];
    const r = proofGaps(items, reg({ 'GAP-B': { world: 'ops', expect: 'green' } }), policy);
    expect(r).toEqual({ cells: 2, gapCells: 2, noE4: 1, byOwner: { TC: { cells: ['A', 'B'], scenes: 2, noE4: ['B'] } } });
  });
});

describe('scene registry of a checkout + the CLI writes contract ⊕ scaffold', () => {
  test('scenes with the same id in different worlds keep their own registrations', () => {
    const registry = sceneRegistry(process.cwd(), policy);
    expect(registry.get('land/BUILD-SIM-DEVICE')).toEqual({ world: 'land', expect: 'green' });
    expect(registry.get('land/GATE-DESK-DISPATCH-ZERO')).toEqual({ world: 'land', expect: 'green' });
    expect(registry.get('ops/BUILD-SIM-DEVICE')?.world).toBe('ops');
    const contract = planCellNew({ id: 'WORLD-COLLISION', claims: ['land fixture'], edges: ['shared id'], world: 'land' }, policy, reg({})).contract;
    const withSharedId = { ...contract, core: contract.core.map(row => ({ ...row, proof: { ...row.proof, ref: 'land/BUILD-SIM-DEVICE' } })) };
    expect(contractSceneGaps(withSharedId, registry, policy).some(gap => gap.ref === 'land/BUILD-SIM-DEVICE')).toBe(false);
  }, 15000);
  test('cell new scaffolds the planned scene in the repo · cell check refuses it while red, by name', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'cell-door-'));
    const logs: string[] = []; const orig = console.log;
    try {
      mkdirSync(join(repo, 'src/ux-sim/worlds/packs/supervisors'), { recursive: true });
      writeFileSync(join(repo, 'src/ux-sim/worlds/packs/supervisors/seed.yaml'), 'schema: 1\nworld: supervisors\nscenarios:\n  - { id: SEED, module: src/ux-sim/sim-world/supervisors/seed.ts }\n');
      console.log = (...a: unknown[]) => { logs.push(a.join(' ')); };
      const cli = new Command().exitOverride();
      registerCellCommands(cli);
      await cli.parseAsync(['node', 'x', 'cell', 'new', 'DOOR-DOG', '--claim', 'the door scaffolds its own scene', '--edge', 'an id already taken', '--world', 'supervisors', '--repo', repo, '--out', join(repo, 'c.yaml'), '--json']);
      const out = JSON.parse(logs.at(-1)!) as { prMustInclude: string[]; e4: { command: string } };
      expect(out.prMustInclude.sort()).toEqual(['src/ux-sim/sim-world/supervisors/door-dog.ts', 'src/ux-sim/worlds/expect/supervisors/door-dog.json', 'src/ux-sim/worlds/packs/supervisors/door-dog.yaml']);
      expect(out.e4.command).toBe('eln sim run supervisors/DOOR-DOG --cell DOOR-DOG');
      expect(parse(readFileSync(join(repo, 'c.yaml'), 'utf8')).core[0].proof).toEqual({ kind: 'sim', ref: 'supervisors/DOOR-DOG', status: 'new' });
      expect(sceneRegistry(repo, policy).get('DOOR-DOG')).toEqual({ world: 'supervisors', expect: 'red' });
      process.exitCode = 0;
      await cli.parseAsync(['node', 'x', 'cell', 'check', 'DOOR-DOG', '--contract', join(repo, 'c.yaml'), '--repo', repo]);
      expect(logs.at(-1)).toContain('scene still red: supervisors/DOOR-DOG');
      expect(process.exitCode).toBe(1);
    } finally {
      console.log = orig; process.exitCode = 0;
      rmSync(repo, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('proof-gaps --retarget — a landed PR\'s passed focused test proves a code claim', () => {
  const base = { contract: 'goal-contract@1' as const, core: [{ id: 'C1', claim: 'c', security4: 'none' as const, proof: { kind: 'sim' as const, ref: 'supervisors/NEW-A', status: 'new' as const } }],
    sim: { device: 'supervisors', status: 'exists' as const },
    edges: [{ id: 'E1', case: 'e', expect: 'pinned' as const, proof: { kind: 'sim' as const, ref: 'supervisors/HAVE-E', status: 'exists' as const } }],
    universe: [{ id: 'U1', universe: 'test' as const, event: 'ev', proof: { kind: 'synthetic' as const, ref: 'eln sim run supervisors/NEW-A --cell X', status: 'exists' as const } }] };
  const registry = reg({ 'HAVE-E': { world: 'supervisors', expect: 'green' } });
  test('core ⊕ universe scene rows → the passed test · edge with a registered scene kept → green-capable', () => {
    const r = retargetCell({ id: 'X', owner: 'TC/a' }, base, registry, ['src/b.test.ts', 'src/a.test.ts'], policy);
    expect(r.cls).toBe('green-capable');
    expect(r.owner).toBe('TC');
    expect(r.contract!.core[0]!.proof).toEqual({ kind: 'test', ref: 'src/a.test.ts', status: 'exists' });
    expect(r.contract!.universe![0]!.proof).toEqual({ kind: 'synthetic', ref: 'bun test src/a.test.ts', status: 'exists' });
    expect(r.e4).toBe('bun test src/a.test.ts');
    expect(r.contract!.edges[0]!.proof.ref).toBe('supervisors/HAVE-E');
  });
  test('the test the cell already names wins · a core-only swap leaves the E4 alone', () => {
    const coreOnly = { ...base, universe: [{ ...base.universe[0]!, proof: { kind: 'synthetic' as const, ref: 'bun test src/z.test.ts', status: 'exists' as const } }] };
    const r = retargetCell({ id: 'X', evidence: 'ran bun test src/z.test.ts · rc 0' }, coreOnly, registry, ['src/a.test.ts', 'src/z.test.ts'], policy);
    expect(r.contract!.core[0]!.proof.ref).toBe('src/z.test.ts');
    expect(r.e4).toBeUndefined();
  });
  test('an edge naming an unwritten scene still owes it (needs-scene) · no landed test → no-landed-test', () => {
    const edgeNew = { ...base, edges: [{ ...base.edges[0]!, proof: { kind: 'sim' as const, ref: 'supervisors/NEW-E', status: 'new' as const } }] };
    expect(retargetCell({ id: 'X' }, edgeNew, registry, ['src/a.test.ts'], policy)).toMatchObject({ cls: 'needs-scene', scenesStillMissing: ['supervisors/NEW-E'] });
    expect(retargetCell({ id: 'X' }, base, registry, [], policy)).toMatchObject({ cls: 'no-landed-test', owner: '(none)' });
  });
  test('C0 (build the sim device) keeps its scene', () => {
    const c0 = { ...base, core: [{ ...base.core[0]!, id: 'C0' }] };
    expect(retargetCell({ id: 'X' }, c0, registry, ['src/a.test.ts'], policy)).toMatchObject({ cls: 'needs-scene', scenesStillMissing: ['supervisors/NEW-A'] });
  });
  test('a scene registered in another world is never called green-capable', () => {
    const wrong = { ...base, core: [{ ...base.core[0]!, proof: { kind: 'sim' as const, ref: 'ops/HAVE-E', status: 'exists' as const } }] };
    expect(retargetCell({ id: 'X' }, wrong, registry, ['src/a.test.ts'], policy).cls).toBe('needs-scene');
  });
});
