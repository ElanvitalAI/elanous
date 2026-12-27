import { deepStrictEqual, equal, match, ok } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { butlerHome, fileMemory } from '../../../judge-butler/memory.js';
import { judgeSceneAuthorLever } from '../../../kit/elan-organ/judge-scene-author.js';
import { liveSelfLevers, selfBreachTick } from '../../../kit/elan-organ/self-breach-act.js';
import { pickCandidates, routeCandidate, verifyGoal, writeGoal } from '../../../kit/fleet-conductor/index.js';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, nodePregate, nodePass, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { prCellBinding } from '../../../land-graph/cell-link.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { evidencePrRefs } from '../../../release-loop/green-triage.js';
import { addItem, appendEvidenceLine, listChecklist, setItem, cellDoor, type ChecklistAddInput } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JUDGE-SCENE-AUTHOR-SUPPLY-PROOF',
  title: 'Supply a missing contract scene and judge its landed receipt',
  async run(ctx) {
    try { await exercise(ctx); return { ok: true }; }
    catch (error) {
      if (error instanceof Error && error.name === 'AssertionError') return simWorldFailure(error.message);
      throw error;
    }
  },
}];

async function exercise(ctx: SimWorldScenarioContext) {
  const root = ctx.universeRoot;
  const now = new Date('2026-12-20T06:00:00Z');
  const id = 'SYNTHETIC-CELL';
  const scene = ctx.scenarioId;
  const ref = 'supervisors/' + scene;
  const path = 'src/ux-sim/sim-world/' + ref + '.ts';
  const proof = { kind: 'sim', status: 'new', ref } as const;
  const contract: GoalContract = { contract: 'goal-contract@1', goal: id, sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim: 'Dispatch a missing proof for an umbrella', security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'Do not dispatch twice for an RFC', expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: 'Inject a refusal', proof }] };
  const original = 'ab'.repeat(20);
  const landed = 'cd'.repeat(20);
  const source = 'src/kit/elan-organ/judge-scene-author.ts';
  const fact = (pr: number, head: string, file: string, body: string): PrFacts => ({
    pr, merged: true, landedHead: head, files: [file], securityFindings: [], reviewCoreClear: true, securityClear: true,
    binding: prCellBinding({ title: '', body }, [{ id }]),
    receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, grade: 'L2',
      focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 },
  });
  const facts = new Map([[44562, fact(44562, original, source, '칸: SYNTHETIC-CELL')]]);
  let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM-H', contract, evidence: 'pull/44562 merged' };
  const jobs: string[] = [];
  const judge = async (step: 'missing' | 'landed' | 'red' | 'green') => {
    const ports: ButlerPorts = {
      memory: fileMemory(join(root, step)), merged: new Set(facts.keys()), readCell: () => cell, freshFacts: () => facts,
      ...(step === 'missing' ? { sceneWorlds: () => new Set<string>() } : {}),
      desk: { collect: () => [], submit(kind, p) {
        jobs.push([kind, p.pr, p.head, p.world, p.scene].join('/'));
        return { key: 'job', status: 'queued', reused: false, requeued: false, attempt: 1 };
      } },
      simSourceAt: (sha, file) => sha === landed && file === path ? readFileSync(import.meta.path, 'utf8') : null,
      simMainIndependent: () => true,
      simSummaries: () => step === 'missing' || step === 'landed' ? [] : [1, 2, 3, 4, 5].flatMap(seed => (step === 'red' ? ['main-eeeeeeeeeeee', '44563-cdcdcdcdcdcd'] : ['44563-cdcdcdcdcdcd']).map(base => ({
        runId: `${base}-s${seed}-${scene}`,
        summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({
          world: 'supervisors', scenario: scene, engine, seed, expected: 'green',
          actual: step === 'red' ? 'fail' : 'pass', verdict: step === 'red' ? 'regression' : 'pass',
          diffFirstLine: null, observedReason: null, dir: root, wallMs: 1,
        })) },
      }))),
      sign: (_, evidence) => { cell = { ...cell, status: 'green', updatedBy: 'JUDGE-BUTLER', evidence }; },
      judgeCriterion: async input => {
        const line = input.evidence[0]!.text.split('\n').map(l => l.trim()).find(l => l.startsWith('match('))!;
        return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({
          id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: ['SCENE'], reason: line,
        })) };
      },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const tick = await runTick({ now, version: null, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
    ctx.recorder.event(step, { refused: tick.signRefused, jobs: [...jobs], signed: tick.signed });
    return tick;
  };
  const refusal = await judge('missing');
  match(refusal.signRefused[0]?.why ?? '', /계약 장면 미등록/);
  const home = butlerHome(root);
  mkdirSync(home, { recursive: true });
  const file = join(home, 'last-tick.json');
  writeFileSync(file, JSON.stringify(refusal));
  const actor = 'JUDGE-BUTLER';
  const lever = 'judge-scene-author';
  ok(liveSelfLevers(actor, root)[lever]);
  const added: ChecklistAddInput[] = [];
  const originals: Array<{ id: string; status: string; evidence: string; contract?: GoalContract }> = [{ id, status: 'yellow', evidence: 'pull/44562 merged', contract }];
  let present = false;
  const supply = (min: number) => selfBreachTick({ actor, stateRoot: root, now: new Date(+now + min * 60_000),
    flow: { kpi: 'greens_per_hour', dir: 'at_least', value: 0, target: 10 },
    levers: { [lever]: judgeSceneAuthorLever(root, {
      board: () => ({ version: '9.9.9', cells: [...originals, ...added.map(a => ({ ...a, status: 'yellow' }))],
        add: item => { cellDoor(item); added.push(item); } }),
      diff: pr => pr === 44562 ? '5\t0\tsrc/kit/elan-organ/judge-scene-author.ts' : null,
      worlds: () => new Set(present ? [scene] : []),
    }) },
  });
  const first = supply(0);
  equal(first.pulled[0]?.lever, lever, JSON.stringify(first.failed));
  equal(added.length, 1, 'Expected one board implementation for the refused scene');
  const item = added[0]!;
  const policy = loadFleetConductorPolicy();
  const candidate = pickCandidates('9.9.9', [{ ...item, status: 'yellow' }], new Set(), policy, 1)[0]!;
  equal(candidate.kind, 'sim-scene'); // fleet-conductor.yaml: scene authoring shares the evidence stage
  const route = routeCandidate(candidate, policy);
  equal(route.route, 'goal', route.why);
  const summary = `CHILD_RESULT ${item.id} pr=44563 head=cdcdcdcdcdcd evidence=eln sim run ${ref} --cell ${item.id}`;
  const goal = writeGoal(candidate, item.title, policy);
  deepStrictEqual(verifyGoal(item.id, goal, policy), []);
  for (const text of [path, source, 'Dispatch a missing proof for an umbrella', 'Do not dispatch twice for an RFC', 'sim new ' + ref]) ok(goal.includes(text), text);
  const line = goal.split('\n').find(l => l.startsWith('칸: SYNTHETIC-CELL'))!;
  ok(line.includes(item.id));
  equal(supply(6).pulled.length, 0);
  const row = refusal.scaleQueue![0]!;
  for (let n = 1; n <= 4; n++) {
    const other = { ...originals[0]!, id: 'OTHER-' + n };
    originals.push(other);
    writeFileSync(file, JSON.stringify({ scaleQueue: [{ ...row, cell: other.id }] }));
    const tick = supply(6 + n * 6);
    if (n === 4) ok(tick.skipped.some(x => x.lever === lever && x.why.includes('cap 4/h')));
  }
  equal(added.length, 4);
  writeFileSync(file, JSON.stringify({ scaleQueue: [{ ...row, cell: 'NO-CONTRACT' }] }));
  originals.push({ ...originals[0]!, id: 'NO-CONTRACT', contract: undefined });
  match(supply(70).failed[0]?.why ?? '', /contract intake/);
  present = true;
  writeFileSync(file, JSON.stringify(refusal));
  facts.set(44563, fact(44563, landed, path, line));
  const previous = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  const boardRoot = mkdtempSync('/tmp/scene-pass-');
  setElanousConfigDir(boardRoot);
  try {
    const { version } = candidate;
    addItem(version, { id, title: id, contract, doneCriterion: 'Dispatch a missing proof', dispatchKind: 'code' });
    setItem(version, id, { evidence: originals[0]!.evidence }, actor);
    addItem(version, item);
    const host = ctx.scenarioId;
    const ports = {
      readBatch: () => JSON.stringify({ envelopes: [{ id: item.id, state: 'done', summary }] }),
      hosts: () => [host], pregateStart: () => ({ ok: true, detail: '' }),
      pregatePoll: () => ({ rc: 0, lastLine: JSON.stringify({ status: policy.pregate.passStatus, head: landed }) }),
      prView: () => ({ state: 'MERGED', head: landed, draft: false }),
      boardList: (v: string) => listChecklist(v).items,
      boardSet: (key: string, v: string, doneCriterion: string) => !!setItem(v, key, { doneCriterion }, actor),
      evidenceAdd: (v: string, key: string, text: string) => appendEvidenceLine(v, key, text, actor),
    } as unknown as ConductorPorts;
    const deps = { now, dir: root, policy, ports, runId: scene };
    const at = now.toISOString();
    const ledger: Ledger = {
      goals: { [item.id]: { ...candidate, goal, route: 'goal', why: scene, status: 'placed', attempts: 1, at, triedHosts: [host], batch: scene } },
      batches: { [scene]: { id: scene, host, goals: [item.id], state: 'placed', at, account: null } }, pregates: {},
    };
    writeFileSync(ledgerPath(deps), JSON.stringify(ledger));
    nodeHarvest(deps);
    equal(readLedger(deps).pregates['44563']?.cell, item.id);
    nodePregate(deps);
    nodePregate(deps);
    await nodePass(deps);
    const board = listChecklist(version).items;
    ok(board.find(x => x.id === item.id)?.doneCriterion?.includes(`eln sim run ${ref} --cell ${item.id}`));
    const sourceCell = board.find(x => x.id === id)!;
    const prs = evidencePrRefs(sourceCell.evidence ?? '');
    ctx.recorder.event('fleet-pass', { id, prs });
    deepStrictEqual(prs, [44562, 44563], 'Fleet pass must append the scene PR to the source cell');
    cell = sourceCell;
  } finally {
    if (previous) setElanousConfigDir(previous, previousSource); else resetElanousConfigDir();
    rmSync(boardRoot, { recursive: true, force: true });
  }
  await judge('landed');
  deepStrictEqual(jobs, ['sim-scene/44563/' + landed + '/' + ref]);
  const red = await judge('red');
  match(red.signRefused[0]?.why ?? '', /scene-red/);
  equal(cell.status, 'yellow');
  // Remove the id from the board snapshot: the registry alone must suppress a stale request.
  added.shift();
  equal(supply(80).pulled.length, 0);
  equal(added.length, 3);
  deepStrictEqual((await judge('green')).signed, [id]);
  equal(cell.status, 'green');
}
