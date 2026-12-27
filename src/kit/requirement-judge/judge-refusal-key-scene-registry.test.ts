// JUDGE-REFUSAL-KEY-SCENE-REGISTRY (12-18 초록 0: 14 칸이 설치본에 이미 등록된 장면을 «계약 장면 미등록» 으로 최대 180분 carry).
// The SAME runTick as live, two ticks: tick 1 judges two refused cells while cell U's contract scene is not in the running build's
// registry (a rail update has not brought it yet) · between the ticks the rail registers it (only the registry seam moves — PR
// heads · receipts · contract stay) · tick 2 must re-judge U (no carry · its door re-opened) while K — registered in both ticks —
// keeps its carried refusal. Only the outer boundaries are replaced: the registry (the ports' sceneWorlds seam · no module mock), the checklist/PR-fact ports, the clock.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runTick } from '../../judge-butler/body.js';
import { fileMemory } from '../../judge-butler/memory.js';
import { contractSceneRegistrationKey } from './contract-evidence.js';
import { simWorldScenes } from './sim-evidence.js';
import { withPolicies } from '../../loop-agent/policy-context.js';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';
import type { ButlerPorts } from '../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../judge-butler/done-when.js';
import type { GoalContract } from '../goal-contract/index.js';

const U_SCENE = 'GOAL-JUDGE-REFUSAL-KEY-REGISTRY-FIXTURE-U';
const K_SCENE = 'GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF'; // registered on main
/** The injected registry (the ports' sceneWorlds seam): the real one ⊕ U's scene once the «rail» has brought it. No module mock. */
let uRegistered = false;
const sceneWorlds = (world: string): ReadonlySet<string> | undefined => {
  const set = simWorldScenes(world);
  return world === 'supervisors' && set && uRegistered ? new Set([...set, U_SCENE]) : set;
};
const REPO = resolve(import.meta.dir, '../../..');
/** The judge butler's shipped agent.yaml policies (refusal_cache_max_age_min · door_hold_min) — the tick runs under them, as live. */
const policies = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled?.policies ?? {};

const T0 = Date.parse('2026-12-18T11:00:00.000Z');
const head = (pr: number): string => (pr.toString(16).padStart(8, '0') + 'c0ffee').repeat(4).slice(0, 40);
const contractOf = (scene: string): GoalContract => {
  const proof = { kind: 'sim', ref: `supervisors/${scene}`, status: 'exists' } as const;
  return { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'the scene passes', security4: 'none', proof }], edges: [] };
};

let root = '';
beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'judge-refusal-key-registry-')); });
afterAll(() => { rmSync(root, { recursive: true, force: true }); uRegistered = false; });

test('a rail that registers a contract scene re-judges that cell next tick · a cell already registered keeps its carry', async () => {
  const cells = new Map<string, CellIn>(); const facts = new Map<number, PrFacts>();
  const add = (id: string, pr: number, scene: string) => {
    const h = head(pr);
    cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'the scene passes on the landed head',
      contract: contractOf(scene), updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
    // r1 core review not clear → both cells are refused in both ticks (the refusal itself is not under test — its carry is)
    facts.set(pr, { pr, merged: true, landedHead: h, files: ['src/judge-butler/body.ts'], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: false, securityClear: true,
      receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/body.test.ts'] } });
  };
  add('U', 48101, U_SCENE); add('K', 48102, K_SCENE);
  let nowMs = T0;
  const memory = fileMemory(root);
  const ports: ButlerPorts = {
    memory, sceneWorlds, merged: new Set(facts.keys()), clockMs: () => nowMs,
    sign() { throw new Error('no cell may sign here'); },
    readCell: id => cells.get(id) ?? null,
    freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]?.id ?? 'x'], reason: 'seeded' })) }),
    simSummaries: () => [], prSimSummaries: () => [],
    // The synthetic landed heads contain a readable scene; no receipt is supplied.
    simSourceAt: () => 'export const scene = () => true;',
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  };
  const tick = () => withPolicies(policies, () => runTick({ now: new Date(nowMs), version: '0.4.19', build: 'b'.repeat(40), cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] }, ports));

  expect(policies.refusal_cache_max_age_min).toBeGreaterThan(10);
  // tick 1 — U's scene is not in the running build yet
  expect(contractSceneRegistrationKey(cells.get('U')!.contract, sceneWorlds)).toBe(`supervisors/${U_SCENE}`);
  expect(contractSceneRegistrationKey(cells.get('K')!.contract, sceneWorlds)).toBe('');
  const t1 = await tick();
  expect(t1.signed).toEqual([]);
  expect(t1.signRefused.map(x => x.cell).sort()).toEqual(['K', 'U']);
  const door1 = memory.readState().door ?? {};

  // the rail registers U's scene · nothing else moves · 10 min on (well inside refusal_cache_max_age_min / door_hold_min)
  uRegistered = true; nowMs += 10 * 60_000;
  expect(contractSceneRegistrationKey(cells.get('U')!.contract, sceneWorlds)).toBe('');
  const t2 = await tick();
  const u = t2.signRefused.find(x => x.cell === 'U'); const k = t2.signRefused.find(x => x.cell === 'K');
  expect(u).toBeDefined(); expect(k).toBeDefined();
  expect(u!.carriedMin).toBeUndefined();   // judged again on the new registry
  expect(k!.carriedMin).toBe(10);          // unchanged inputs → carried with its tick-1 reason
  expect(t2.refusalCache?.changed).toBeGreaterThanOrEqual(1);
  expect(t2.refusalCache?.changedBy.contract).toBe(1);
  const door2 = memory.readState().door ?? {};
  // a door block U had from tick 1 does not outlive the registration (gone, or re-written on the new fingerprint)
  if (door1.U) expect(door2.U?.fp === door1.U.fp && door2.U?.at === door1.U.at).toBe(false);
  if (door1.K) expect(door2.K?.fp).toBe(door1.K.fp);
}, 120_000);
