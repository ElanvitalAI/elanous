import { deepStrictEqual, equal, match, ok, throws } from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { sceneAuthorId } from '../../../kit/elan-organ/scene-author-id.js';
import { liveSelfLevers, loadSelfBreachPolicy } from '../../../kit/elan-organ/self-breach-act.js';
import { needOf } from '../../../kit/grid/green-needs.js';
import { pickCandidates, routeCandidate, writeGoal } from '../../../kit/fleet-conductor/index.js';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, nodePregate, nodePass, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { prCellBinding } from '../../../land-graph/cell-link.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { evidencePrRefs } from '../../../release-loop/green-triage.js';
import { addItem, appendEvidenceLine, listChecklist, setItem, type ChecklistAddInput } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JUDGE-SCENE-AUTHOR-SUPPLY-PROOF',
  title: 'The judge makes no cell of a missing scene, says so at the cell, and an old order still ends well',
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
  const source = 'src/kit/elan-organ/judge-caps.ts';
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
    const desk: NonNullable<ButlerPorts['desk']> = { collect: () => [], submit(kind, p) {
      jobs.push([kind, p.pr, p.head, p.world, p.scene].join('/'));
      return { key: 'job', status: 'queued', reused: false, requeued: false, attempt: 1 };
    } };
    const ports: ButlerPorts = {
      memory: fileMemory(join(root, step)), merged: new Set(facts.keys()), readCell: () => cell, freshFacts: () => facts,
      ...(step === 'missing' ? { sceneWorlds: () => new Set<string>() } : {}),
      // Once receipts arrive, judge them without enqueuing a fresh run in the same round.
      ...(step === 'missing' || step === 'landed' ? { desk } : {}),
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
  // The fact stays where it was: the judge names the cell and the reason, and the grid counts the cell under «write-scene» with the name of the scene.
  deepStrictEqual(refusal.scaleQueue?.map(r => [r.cell, r.pr]), [[id, 44562]]);
  deepStrictEqual(needOf({ id, prs: [44562], landed: [44562], unbound: [], own: true, scenes: [ref], missing: [ref], state: { state: 'none' }, product: true, live: false }),
    ['write-scene', `not on main: ${ref}`]);
  // No lever of the judge writes a cell: its table names none that does, and each it names has a body.
  const actor = 'JUDGE-BUTLER', levers = loadSelfBreachPolicy().actors[actor]!.levers.map(l => l.lever);
  deepStrictEqual(levers, ['landed-review-core-request', 'judge-scene-request', 'judge-evidence-rerequest', 'judge-defect-bundle'], 'The judge has a lever that makes cells');
  deepStrictEqual(Object.keys(liveSelfLevers(actor, root)), levers);
  // An order of the days before, as it still stands on the board.
  const item: ChecklistAddInput = { id: sceneAuthorId(id, ref), title: `Author ${ref} for ${id}`, dispatchKind: 'code', priority: 'P0', source: `judge-scene-author ${id} ${ref}`,
    origin: { by: 'hand', via: 'cli' }, body: `The contract of ${id} names a scene that main does not have`,
    doneCriterion: [`Prove ${id} with synthetic events at the real entry point in ${path}`, `칸: ${id} · ${sceneAuthorId(id, ref)}`].join('\n'),
    contract: { ...contract, goal: sceneAuthorId(id, ref), core: [{ id: 'C1', claim: `Prove ${id} at its entry`, security4: 'none', proof }], edges: [{ id: 'E1', case: 'The order of an earlier day', expect: 'pinned', proof }] } };
  const policy = loadFleetConductorPolicy();
  const candidate = pickCandidates('9.9.9', [{ ...item, status: 'yellow' }], new Set(), policy, 1)[0]!;
  equal(candidate.kind, 'sim-scene'); // fleet-conductor.yaml: scene authoring shares the evidence stage
  const route = routeCandidate(candidate, policy);
  equal(route.route, 'goal', route.why);
  const summary = `CHILD_RESULT ${item.id} pr=44563 head=cdcdcdcdcdcd evidence=eln sim run ${ref} --cell ${item.id}`;
  const goal = writeGoal(candidate, item.title, policy);
  const line = goal.split('\n').find(l => l.startsWith('칸: SYNTHETIC-CELL'))!;
  ok(line.includes(item.id));
  facts.set(44563, fact(44563, landed, path, line));
  const previous = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  const boardRoot = mkdtempSync('/tmp/scene-pass-');
  setElanousConfigDir(boardRoot);
  try {
    const { version } = candidate;
    addItem(version, { id, title: id, contract, doneCriterion: 'Dispatch a missing proof', dispatchKind: 'code' });
    setItem(version, id, { evidence: 'pull/44562 merged' }, actor);
    addItem(version, item);
    // Whoever still tries to write one under the old maker is turned away at the board.
    throws(() => addItem(version, { ...item, id: sceneAuthorId(id, ref + '-2'), origin: { by: 'generator', generator: 'judge-scene-author', purpose: 'work' } }), /makes no cells any more/u);
    deepStrictEqual(listChecklist(version).items.map(x => x.id).sort(), [item.id, id].sort());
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
  match(red.signRefused[0]?.why ?? '', /scene-red/, JSON.stringify({ signed: red.signed, notSigned: red.notSigned, doorBlocked: red.doorBlocked, doorHeld: red.doorHeld }));
  equal(cell.status, 'yellow');
  deepStrictEqual((await judge('green')).signed, [id]);
  equal(cell.status, 'green');
}
