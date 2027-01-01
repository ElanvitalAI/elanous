import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { elanGoalContract, mainRedGoalContract } from '../../../kit/fleet-conductor/external-goal.js';
import { applyGoalWrite } from '../../../kit/fleet-conductor/goal-queue.js';
import { loadFleetConductorPolicy, readLedger, ledgerPath, nodeHarvest } from '../../../kit/fleet-conductor/graph-nodes.js';
import { verifyGoal } from '../../../kit/fleet-conductor/index.js';
import { checkCoreEdgeProof } from '../../../kit/principles-lint/core-edge-proof.js';
import { contractDocumentBlock, contractFromGoal, parseGoalContract, settledFromContract } from '../../../kit/goal-contract/index.js';
import { contractRowsState } from '../../../kit/goal-contract/copied-rows.js';
import { contractEvidenceCommand } from '../../../kit/contract-intake/e4-command.js';
import { contractEvidence } from '../../../kit/requirement-judge/contract-evidence.js';
import { assessCriterionForSign } from '../../../kit/requirement-judge/sign-decision.js';
import { redTestRefusal } from '../../../kit/gate-desk/main-repair-proof.js';
import { passesNow, testPathIn } from '../../../worker/already-green.js';
import { countGreenTransitions } from '../../../loops/greens-flow.js';
import { greenSweepCandidates } from '../../../task-agent/green-sweep.js';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { runTick } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const FILE = 'src/example.test.ts', TEST = `${FILE} > adds > works`, ID = 'FU-MAIN-TEST', SHA = 'a'.repeat(40), HEAD = 'b'.repeat(40);
const own = { edge: 'The repair is removed and the failure returns', event: 'The failed check runs on main' };
const contract = () => mainRedGoalContract(ID, 'The failed test is green', own, TEST, FILE);
const check = (c: ReturnType<typeof contract>, jobs: any[], files = ['src/example.ts'], eventReceipts: string[] = []) => contractEvidence(c, {
  sim: { need: 'none' }, focusedTests: [FILE], eventReceipts, redTestJobs: jobs,
  reviewCoreClear: true, securityClear: true,
  redTestPrs: [{ pr: 7, merged: true, landedHead: HEAD, files }],
});
function job(root: string, before = 'fail', after = 'pass', measured = TEST) {
  mkdirSync(root, { recursive: true });
  const path = join(root, 'receipt.json');
  writeFileSync(path, JSON.stringify({ key: 'cheap-check-sim', attempt: 1, head: HEAD, main: SHA, rc: 0, verdict: 'GREEN', failures: [], redTest: { test: measured, main: SHA, before, after } }));
  return { key: 'cheap-check-sim', attempt: 1, kind: 'cheap-check', status: 'done', params: { pr: '7', head: HEAD, main: SHA }, result: { rc: 0, receiptPath: path }, updatedAt: '2026-12-25T00:00:00Z' } as any;
}
async function dispatch(root: string, ref: string) {
  await submitFailure('A check failed', { kind: 'test', ref, by: 'SIM' }, root, Date.parse('2026-12-25T00:00:00Z'));
  await sweepFailures(root, Date.parse('2026-12-25T00:00:00Z'), { brain: async () => 'P0 surgery STRUCTURAL', register() {} });
  const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
  return Object.values(readLedger({ dir }).goals)[0]!;
}
async function doors(ctx: SimWorldScenarioContext) {
  const row = await dispatch(join(ctx.universeRoot, 'named'), TEST);
  assert.equal(row.contract?.red_test, TEST);
  assert.equal(row.contract?.core[0]?.proof.ref, `bun test ${FILE}`);
  assert.ok([...row.contract!.core, ...row.contract!.edges, ...row.contract!.universe!].every(r => r.proof.kind === 'synthetic' && r.proof.status === 'exists'));
  assert.deepEqual(verifyGoal(row.id, row.goal!, loadFleetConductorPolicy()), []);
  const launch = checkCoreEdgeProof('launch', { subject: 'goal', id: row.id, goalText: row.goal!, contract: parseGoalContract(row.contract) } as any);
  assert.equal(launch.error, undefined);
  assert.ok('value' in contractFromGoal({ goal: row.goal!, contract: row.contract }));
  assert.equal(contractRowsState({ id: row.id, contract: row.contract }, []).state, 'own');
  assert.equal(contractEvidenceCommand(row.id, row.contract, () => true).outcome, 'derived');
  assert.ok('error' in parseGoalContract({ ...row.contract, red_test: 4 }));
  const unnamed = await dispatch(join(ctx.universeRoot, 'unnamed'), 'a suite without a test file');
  assert.equal(unnamed.contract?.red_test, undefined);
  assert.equal(unnamed.contract?.core[0]?.proof.kind, 'sim');
  assert.equal(unnamed.contract?.core[0]?.proof.status, 'new');
}
async function green(ctx: SimWorldScenarioContext) {
  const root = join(ctx.universeRoot, 'runs'); mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'green.test.ts'), "import {test} from 'bun:test'; test('green',()=>{});\n");
  writeFileSync(join(root, 'skip.test.ts'), "import {test} from 'bun:test'; test('green',()=>{}); test.skip('skipped',()=>{});\n");
  writeFileSync(join(root, 'empty.test.ts'), "import 'bun:test';\n");
  const run = (f: string) => passesNow(f, argv => spawn(argv[0]!, argv.slice(1), { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }), AbortSignal.timeout(30000));
  assert.equal(await run('skip.test.ts'), null); assert.equal(await run('empty.test.ts'), null);
  assert.equal(await passesNow('empty.test.ts', () => spawn(process.execPath, ['-e', "console.error(' 0 pass\\n 0 fail')"], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }), AbortSignal.timeout(30000)), null);
  assert.equal(testPathIn(root, 'src/missing.test.ts'), null); assert.equal(await run('green.test.ts'), 1);
  const dir = join(ctx.universeRoot, 'state', 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const at = '2026-12-25T00:00:00.000Z';
  const goal = { id: ID, version: 'sim', kind: 'main-red', external: true, world: 'ops', priority: 'P0', title: 'repair', done: 'If already green, close without opening a PR', why: 'failure-inbox sim', route: 'goal', at, status: 'placed', batch: 'b', attempts: 0, triedHosts: [], goal: `Task: {"ref":"${TEST}"}` };
  const batch = { id: 'b', host: 'synthetic', goals: [ID], at, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local', goalKinds: {} };
  writeFileSync(ledgerPath({ dir }), JSON.stringify({ goals: { [ID]: goal }, batches: { b: batch }, pregates: {} }));
  const env = { id: ID, state: 'done', testedGreen: true, summary: `CHILD_RESULT ${ID} pr=none test-green ${SHA} 1 pass 0 fail` };
  const ports = { hosts: () => ['synthetic'], readBatch: () => JSON.stringify({ envelopes: [env] }), prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [] };
  nodeHarvest({ dir, now: new Date('2026-12-25T00:10:00Z'), ports, policy: loadFleetConductorPolicy(), runId: 'sim' } as any);
  const saved = readLedger({ dir }).goals[ID]!; assert.equal(saved.status, 'done'); assert.equal(saved.pr, undefined);
  assert.equal(saved.greenReceipt, `test green ${SHA} 1 pass 0 fail`);
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8');
  assert.ok(events.includes('failure-test-green') && events.includes(FILE) && events.includes(SHA) && events.includes('1 pass 0 fail'));
}
async function signed(ctx: SimWorldScenarioContext) {
  const c = contract(), j = job(join(ctx.universeRoot, 'a'));
  const yes = check(c, [j]); assert.equal(yes.redTestPassed, true); assert.ok(yes.passedProofs.has(`synthetic:bun test ${FILE}`)); assert.ok(yes.passedUniverseRows?.has('U1'));
  assert.equal(settledFromContract(c, yes).settled, true);
  assert.equal((await assessCriterionForSign({ cellId: ID, criterion: 'The failed test is green', evidence: [], settlement: { contract: c, evidence: yes } }, { judge: undefined, decompose: undefined })).sign, true);
  const e4 = `E4 test 층 — synthetic · 명령: bun test ${FILE} · rc 0`;
  for (const evidence of [check(c, [], ['src/example.ts'], [e4, 'pass']), check(c, [j], [FILE]), check(c, [j], ['src/ux-sim/sim-world/land/scene.ts']),
    check(c, [job(join(ctx.universeRoot, 'b'), 'pass')]), check(c, [job(join(ctx.universeRoot, 'c'), 'fail', 'pass', 'other.test.ts > wrong')])]) {
    assert.equal(evidence.redTestPassed, false); assert.equal(evidence.passedProofs.size, 0); assert.equal(evidence.passedUniverseRows?.size, 0);
    assert.equal(settledFromContract(c, evidence).settled, false);
    assert.equal((await assessCriterionForSign({ cellId: ID, criterion: 'The failed test is green', evidence: [], settlement: { contract: c, evidence } }, { judge: undefined, decompose: undefined })).sign, false);
  }
  for (const [name, jobs, files, shouldSign] of [
    ['record', [j], ['src/example.ts'], true], ['e4', [], ['src/example.ts'], false],
    ['test-changed', [j], [FILE], false], ['main-green', [job(join(ctx.universeRoot, 'd'), 'pass')], ['src/example.ts'], false],
  ] as const) {
    const fact = { pr: 7, merged: true, landedHead: HEAD, files, securityFindings: [], reviewCoreClear: true, securityClear: true,
      binding: { declared: [ID], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: { head: HEAD, dir: 'sim', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [FILE], grade: 'L2' } };
    const facts = new Map([[7, fact]]);
    let cell: any = { id: ID, title: ID, status: 'yellow', owner: 'SIM', contract: c, evidence: `pull/7 merged\nE4 test 층 — runId sim · 칸 ${ID} · 명령: bun test ${FILE} · rc 0` };
    const ports: any = { memory: fileMemory(join(ctx.universeRoot, `judge-${name}`)), merged: new Set([7]), readCell: () => cell,
      freshFacts: () => facts, simSummaries: () => [], redTestJobs: () => jobs,
      sign: (_id: string, text: string) => { cell = { ...cell, status: 'green', evidence: text }; },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
    const tick = await runTick({ now: new Date(), version: null, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] } as any, ports);
    assert.equal(cell.status === 'green', shouldSign, `${name}: ${JSON.stringify(tick)}`);
  }
  // 300 waiting cells: the check files of the desk are read once in a pass.
  let reads = 0;
  const many = Array.from({ length: 300 }, (_, i) => ({ id: `${ID}-${i}`, title: ID, status: 'yellow', owner: 'SIM', contract: c,
    evidence: `pull/7 merged\nE4 test 층 — runId sim · 칸 ${ID}-${i} · 명령: bun test ${FILE} · rc 0` })) as any[];
  const shared = new Map([[7, { pr: 7, merged: true, landedHead: HEAD, files: ['src/example.ts'], securityFindings: [], reviewCoreClear: true, securityClear: true,
    binding: { declared: many.map(row => row.id), title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
    receipt: { head: HEAD, dir: 'sim', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [FILE], grade: 'L2' } }]]) as any;
  const pass = await runTick({ now: new Date(), version: null, cells: many, prFacts: shared, holds: [], blocks: [], hands: [] } as any, { memory: fileMemory(join(ctx.universeRoot, 'judge-many')),
    merged: new Set([7]), readCell: (id: string) => many.find(row => row.id === id), freshFacts: () => shared, simSummaries: () => [], redTestJobs: () => { reads++; return [j]; },
    sign: () => {}, expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null } as any);
  assert.equal(reads, 1, `${reads} readings: ${JSON.stringify(pass).slice(0, 300)}`);
  assert.equal(redTestRefusal({ id: ID, kind: 'main-red', goal: `## CONTRACT\n\n\`\`\`yaml\n${JSON.stringify(c)}\n\`\`\`` }, [], { number: 7, head: HEAD }, ['src/example.ts'], [], () => true)?.kind, 'no-check');
}
async function old() {
  const prior = elanGoalContract(ID, 'Old claim', own), replacement = contract();
  const oldBlock = `## CONTRACT\n\`\`\`yaml\n${JSON.stringify(prior)}\n\`\`\``;
  const row = { id: ID, kind: 'main-red', status: 'failed', at: '2026-12-25T00:00:00Z', attempts: 0, triedHosts: [], contract: prior, goal: oldBlock } as any;
  const goals = { [ID]: row };
  applyGoalWrite(goals, { op: 'launch', id: ID, at: '2026-12-25T00:01:00Z', retry: true, keepHosts: false, row: { ...row, contract: replacement, goal: contractDocumentBlock(replacement) } } as any);
  assert.equal(JSON.stringify(goals[ID].contract), JSON.stringify(prior));
  assert.equal(goals[ID].goal, oldBlock);
  // Any other goal may be asked again with a corrected contract.
  const other = { ['CELL-A']: { ...row, id: 'CELL-A', kind: 'cell' } } as any;
  applyGoalWrite(other, { op: 'launch', id: 'CELL-A', at: '2026-12-25T00:01:00Z', retry: true, keepHosts: false, row: { ...other['CELL-A'], contract: replacement, goal: contractDocumentBlock(replacement) } } as any);
  assert.equal(JSON.stringify(other['CELL-A'].contract), JSON.stringify(replacement));
}
async function counted(ctx: SimWorldScenarioContext) {
  const at = '2026-12-25T00:00:00Z', now = Date.parse(at) + 60000;
  const history = [{ field: 'status', from: 'yellow', to: 'green', at }] as any;
  const before = countGreenTransitions(history, now);
  await green(ctx);
  assert.equal(before, 1); assert.equal(countGreenTransitions([...history, { field: 'status', from: 'placed', to: 'done', at }] as any, now), before);
  assert.deepEqual(greenSweepCandidates({ id: ID, status: 'yellow', evidence: `test green ${SHA} 1 pass 0 fail` } as any, 'sim', []), []);
}
async function landing(ctx: SimWorldScenarioContext) {
  const root = join(ctx.universeRoot, 'landing'), repo = join(root, 'repo'), state = join(root, 'state');
  mkdirSync(repo, { recursive: true }); mkdirSync(state, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'product.ts'), 'export const value = 1;\n');
  git('add', '.'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
  writeFileSync(join(repo, 'product.ts'), 'export const value = 2;\n'); git('commit', '-qam', 'repair'); const head = git('rev-parse', 'HEAD');
  const dir = join(state, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [ID]: { id: ID, kind: 'main-red', pr: 7, goal: contractDocumentBlock(contract()) } }, batches: {}, pregates: {} }));
  writeFileSync(join(state, 'config.json'), JSON.stringify({ land: { graph: { repo } } }));
  const receipt = join(root, 'receipt.json');
  writeFileSync(receipt, JSON.stringify({ key: 'cheap-check-sim', attempt: 1, head, main, rc: 0, verdict: 'GREEN', failures: [] }));
  liveDeskStore(state).write({ key: 'cheap-check-sim', attempt: 1, kind: 'cheap-check', status: 'done', queuedAt: '2026-12-25T00:00:00Z', updatedAt: '2026-12-25T00:00:00Z', params: { pr: '7', head, main }, result: { rc: 0, receiptPath: receipt } } as any);
  const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  try {
    setElanousConfigDir(state);
    const deps = defaultLandDeps({ stateRoot: state });
    const verdict = deps.reviewHold!({ number: 7, head, title: 'repair', files: ['product.ts'], labels: [] } as any, null);
    assert.equal(verdict?.admit, false); assert.equal(verdict?.cls, 'review-required'); assert.match(verdict?.why ?? '', /check did not measure the red test/);
  } finally { if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir(); }
}
const cases: [string, string, (ctx: SimWorldScenarioContext) => Promise<void>][] = [
  ['MAIN-REPAIR-CONTRACT-NO-NEW-SCENE', 'A named failure uses its existing test', doors],
  ['MAIN-REPAIR-GREEN-NEEDS-A-RUN', 'A close needs a real green test run', green],
  ['MAIN-REPAIR-SIGNED-ONLY-BY-THE-RECORD', 'Only the red test record signs', signed],
  ['MAIN-REPAIR-CLOSED-IS-NOT-A-GREEN-CELL', 'A close is not a green cell', counted],
  ['MAIN-REPAIR-OLD-GOAL-KEEPS-ITS-CONTRACT', 'Retries retain the contract', old],
  ['MAIN-REPAIR-LANDING-NEEDS-RECORD', 'Landing refuses an unmeasured repair', landing],
];
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, title, run]) => ({ id, title, async run(ctx) { await run(ctx); return { ok: true }; } }));
