// JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE (OP 12-12 정본): C0 «build sim device <d>» is settled once <d>'s world is on main — at the
// door (never written as unbuilt work), at judge time (stored rows whatever their status), in the door lint and the cell-door gaps
// (pair-keyed world/scene) — and a «no merged PR» binding verdict records once per change, not once per tick.
import { beforeAll, expect, test } from 'bun:test';
import { parseGoalContract, type GoalContract } from '../goal-contract/index.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contractSceneGaps, loadCellDoorPolicy, sceneAt, sceneRegistry, type SceneRow } from '../cell-door/index.js';
import { settleExistingDevice } from '../../release-loop/checklist.js';
import { notSignedFingerprint } from './binding-fingerprint.js';
import { runTick } from '../../judge-butler/body.js';
import { fileMemory } from '../../judge-butler/memory.js';
import { contractEvidence, contractUnregisteredScenes } from './contract-evidence.js';
import { DEVICE_SCENE, deviceWorldRegistered, sceneRegisteredIn, simSceneIndex } from './sim-evidence.js';

beforeAll(() => { simSceneIndex(); }, 60_000);

function contractFor(device: string, status: 'new' | 'exists' = 'new'): GoalContract {
  const result = parseGoalContract({
    contract: 'goal-contract@1', sim: { device, status },
    core: [{ id: 'C1', claim: 'Verify the change', security4: 'none', proof: { kind: 'test', ref: 'change.test.ts', status: 'exists' } }],
  });
  if ('error' in result) throw new Error(result.error);
  return result.value;
}

test('scene lookup is keyed by world/scene — a shared id resolves in every world that registers it', () => {
  for (const world of ['desktop', 'op', 'ops', 'supervisors']) expect(sceneRegisteredIn(world, DEVICE_SCENE)).toBe(true);
  // strict for ordinary rows: graph has a world but no BUILD-SIM-DEVICE scene
  expect(sceneRegisteredIn('graph', DEVICE_SCENE)).toBe(false);
  expect(sceneRegisteredIn('graph', 'NO-SUCH-SCENE-C0')).toBe(false);
  // the reserved C0 row only: the device world settles it · a device with no world yet is the cell's own work
  expect(deviceWorldRegistered('graph')).toBe(true);
  expect(deviceWorldRegistered('brand-new-device', () => undefined)).toBe(false);
});

test('the door writes C0 on an existing device as settled · a device with no world stays new', () => {
  const written = settleExistingDevice(contractFor('graph'), () => true);
  expect(written.sim).toEqual({ device: 'graph', status: 'exists' });
  expect(written.core[0]).toMatchObject({ id: 'C0', proof: { ref: 'graph/BUILD-SIM-DEVICE', status: 'exists' } });
  const fresh = settleExistingDevice(contractFor('graph'), () => false);
  expect(fresh.sim?.status).toBe('new');
  expect(fresh.core[0]!.proof.status).toBe('new');
  // the written contract round-trips through the parser (C0 kept as a settled row · no second C0 injected)
  const again = parseGoalContract(JSON.parse(JSON.stringify(written)));
  expect('value' in again && again.value.core.filter(r => r.id === 'C0')).toHaveLength(1);
});

test('judge time: a door-written settled C0 and a stored «status new» C0 both settle on a registered device', () => {
  for (const contract of [settleExistingDevice(contractFor('ops')), contractFor('ops'), contractFor('graph')]) {
    expect(contractUnregisteredScenes(contract)).toEqual([]);
    expect(contractEvidence(contract, { sim: { need: 'none' }, focusedTests: [] })).toMatchObject({ passedCoreRows: new Set(['C0']) });
  }
});

test('cell-door gaps: pair-keyed registry · settled C0 is no gap · C0 of a device without a world is', () => {
  const reg = new Map<string, SceneRow>();
  for (const world of ['ops', 'supervisors']) {
    const row = { world, expect: 'green' as const };
    reg.set(DEVICE_SCENE, row); reg.set(`${world}/${DEVICE_SCENE}`, row);
  }
  reg.set('X', { world: 'graph', expect: 'green' }); reg.set('graph/X', { world: 'graph', expect: 'green' });
  expect(sceneAt(reg, 'ops', DEVICE_SCENE)?.world).toBe('ops');
  const ordinary = (ref: string): GoalContract => ({ ...contractFor('ops', 'exists'), core: [{ id: 'C1', claim: 'c', security4: 'none', proof: { kind: 'sim', ref, status: 'exists' } }] });
  expect(contractSceneGaps(ordinary('ops/BUILD-SIM-DEVICE'), reg, { sceneExpectGreen: true })).toEqual([]);
  expect(contractSceneGaps(contractFor('graph'), reg, { sceneExpectGreen: true })).toEqual([]);
  expect(contractSceneGaps(contractFor('worker'), reg, { sceneExpectGreen: true }).map(g => g.ref)).toEqual(['worker/BUILD-SIM-DEVICE']);
  // a device world with no scene row yet (the registry's world marker) settles C0 too
  reg.set('worker/', { world: 'worker', expect: null });
  expect(contractSceneGaps(contractFor('worker'), reg, { sceneExpectGreen: true })).toEqual([]);
  // an ordinary row naming graph/BUILD-SIM-DEVICE is still a gap (the device exemption is C0's only)
  expect(contractSceneGaps(ordinary('graph/BUILD-SIM-DEVICE'), reg, { sceneExpectGreen: true }).map(g => g.ref)).toEqual(['graph/BUILD-SIM-DEVICE']);
});

test('cell-door gaps on a real checkout: a device world pack with no scene row settles C0 · no pack = the cell builds it', () => {
  const policy = loadCellDoorPolicy();
  const root = mkdtempSync(join(tmpdir(), 'c0-empty-world-'));
  try {
    const packs = join(root, policy.sceneRegistry);
    mkdirSync(packs, { recursive: true });
    expect(contractSceneGaps(contractFor('worker'), sceneRegistry(root, policy), policy).map(g => g.ref)).toEqual(['worker/BUILD-SIM-DEVICE']);
    writeFileSync(join(packs, 'sim-world-worker.yaml'), 'schema: 1\nworld: worker\nscenarios: []\n');
    const registry = sceneRegistry(root, policy);
    expect(registry.get('worker/')?.world).toBe('worker');
    expect(contractSceneGaps(contractFor('worker'), registry, policy)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a «no merged PR of X» verdict fingerprints the binding, not the PR list this tick loaded', () => {
  const v = (why: string) => ({ kind: 'missing' as const, why, missing: ['merged PR declaring «칸: CELL»'] });
  const a = 'missing — no merged PR of CELL — #41554 declares a cell of another release · #41556 declares a cell of another release';
  const b = 'missing — no merged PR of CELL — #41556 declares a cell of another release';
  expect(notSignedFingerprint('CELL', v(a), a)).toBe(notSignedFingerprint('CELL', v(b), b));
  const other = { kind: 'missing' as const, why: 'no PR in evidence', missing: ['receipt'] };
  expect(notSignedFingerprint('CELL', other, 'x')).toBe('x');
});

test('runTick: a foreign-PR list change records no new not-signed case · leaving and re-entering the state records again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'c0-notsigned-'));
  try {
    const id = 'NS-CELL';
    const foreign = (pr: number) => ({ pr, merged: true, landedHead: 'b'.repeat(40), files: ['x.ts'], securityFindings: [], reviewCoreClear: true, securityClear: true,
      binding: { declared: [], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } });
    const both = new Map([[41554, foreign(41554)], [41556, foreign(41556)]]) as never;
    const one = new Map([[41556, foreign(41556)]]) as never;
    const cell = (status: string) => ({ id, title: id, status, owner: 'SIM-H', evidence: 'pull/41554 · pull/41556' }) as never;
    const mem = fileMemory(dir);
    const tick = async (status: string, facts: never) => runTick({ now: new Date(), version: null, cells: [cell(status)], prFacts: facts, holds: [], blocks: [], hands: [] } as never, {
      memory: mem, merged: new Set([41554, 41556]), readCell: () => cell(status), freshFacts: () => facts, simSummaries: () => [],
      sign: () => {}, expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null } as never);
    const notSigned = (): number => existsSync(join(mem.root, 'cases.jsonl')) ? readFileSync(join(mem.root, 'cases.jsonl'), 'utf8').split('\n').filter(l => l.includes('"not-signed"') && l.includes(id)).length : 0;
    await tick('yellow', both);
    expect(notSigned()).toBe(1);
    await tick('yellow', one); // only the foreign list changed
    expect(notSigned()).toBe(1);
    await tick('green', one); // left the not-signed state
    await tick('yellow', one); // came back with the same verdict
    expect(notSigned()).toBe(2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000);
