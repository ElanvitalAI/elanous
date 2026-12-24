import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { greenAlready } from '../../../worker/already-green.js';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldScenarios as opsScenarios } from '../ops/fu-main-fb1217013e65e4b47c61.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const id = 'FU-MAIN-FB1217013E65E4B47C61';
const incident = '92C6BEDAB606CE417CCE-113';

// C1: Run the shipped ops/FU-MAIN-FB1217013E65E4B47C61 entry point (#49855, #51915) and verify:
// 1) failure-inbox recordFailure hash formula,
// 2) bun test runner discovery (unbalanced ')' suite + parameterized test.each),
// 3) pinned main revision check (rejects PR head checkout + read failures),
// 4) unresolved target 92C6BEDAB606CE417CCE-113 remains red with original failure report needed.
async function verifyC1(ctx: SimWorldScenarioContext) {
  const c1Root = join(ctx.universeRoot, 'c1-ops-probe');
  mkdirSync(c1Root, { recursive: true });
  const events: Array<{ kind: string; data: unknown }> = [];

  // Gate hosts do not set CLAUDECODE/AGENT/REPL_ID; under them bun test omits `(pass)` lines.
  const prevEnv = {
    CLAUDECODE: process.env.CLAUDECODE,
    AGENT: process.env.AGENT,
    REPL_ID: process.env.REPL_ID,
  };
  delete process.env.CLAUDECODE;
  delete process.env.AGENT;
  delete process.env.REPL_ID;

  try {
    const out = await opsScenarios[0]!.run({
      ...ctx,
      universeRoot: c1Root,
      recorder: { ...ctx.recorder, event: (kind: string, data: unknown) => events.push({ kind, data }) },
    });
    assert.deepEqual(out, {
      ok: false,
      diff: 'original failure report needed',
      reason: 'original test identity for failure 92C6BEDAB606CE417CCE-113 cannot be restored; unresolved',
    });
    assert.deepEqual(events.map((e) => e.kind), ['fixture-failure', 'runner-discovery', 'main-revision-check']);
    const runnerData = events[1]!.data as { parenSuiteFound?: boolean; parameterizedFound?: boolean };
    assert.equal(runnerData.parenSuiteFound, true, 'expected unbalanced paren suite to be discovered');
    assert.equal(runnerData.parameterizedFound, true, 'expected parameterized test.each to be discovered');
    const mainData = events[2]!.data as { prHeadRejected?: boolean; readFailureRejected?: boolean };
    assert.equal(mainData.prHeadRejected, true, 'expected PR head checkout to be rejected');
    assert.equal(mainData.readFailureRejected, true, 'expected read failure to be rejected');
    return { events: events.map((e) => e.kind), unresolvedRed: true };
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// Partial C1 evidence: the worker runs the named test at a pinned commit before asking a brain.
// The original incident identity remains unknown; this synthetic test does not prove inbox closure.
async function verifyWorkerTestFirst(root: string) {
  const repo = join(root, 'test-first-repo');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'green.test.ts'), "import { test, expect } from 'bun:test';\ntest('already fixed', () => expect(1).toBe(1));\n");
  writeFileSync(join(repo, 'red.test.ts'), "import { test, expect } from 'bun:test';\ntest('still broken', () => expect(1).toBe(2));\n");
  git('add', '.');
  git('commit', '-q', '-m', 'test fixtures');
  const sha = git('rev-parse', 'HEAD');
  const green = await greenAlready({ repo, file: 'green.test.ts', goal: id, base: sha, most: 30 });
  const expected = `CHILD_RESULT ${id} pr=none test-green ${sha} 1 pass 0 fail`;
  assert.equal(green?.split('\n').at(-1), expected,
    `Green test receipt missing: expected ${expected}, observed ${JSON.stringify(green)}`);
  const red = await greenAlready({ repo, file: 'red.test.ts', goal: id, base: sha, most: 30 });
  assert.equal(red, null, `Failing test incorrectly produced a green receipt: expected null, observed ${JSON.stringify(red)}`);
}

// Exercise the launcher and harvest together: neither the test receipt nor its trust marker is fabricated.
async function verifyClosure(root: string) {
  const dir = join(root, 'closure', 'loop-agents', 'fleet-conductor');
  const home = join(root, 'closure');
  const repo = join(home, 'repo');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'green.test.ts'), "import { test, expect } from 'bun:test';\ntest('fixed', () => expect(1).toBe(1));\n");
  writeFileSync(join(repo, 'red.test.ts'), "import { test, expect } from 'bun:test';\ntest('broken', () => expect(1).toBe(2));\n");
  git('add', '.'); git('commit', '-qm', 'test fixtures');
  const sha = git('rev-parse', 'HEAD');
  const redId = `${id}-RED`;
  const ids = [id, redId];
  const at = '2026-12-23T00:00:00.000Z';
  const rows = Object.fromEntries(ids.map((key, i) => [key, {
    id: key, version: 'sim', priority: 'P0', title: key, kind: 'main-red', external: true, world: 'supervisors',
    done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.',
    route: 'goal', why: 'failure-inbox sim', at, status: 'placed', batch: 'b', attempts: 0, triedHosts: [],
    goal: `Repair ${i ? 'red' : 'green'} test`,
  } satisfies GoalRow]));
  const goals = join(home, 'goals.json');
  writeFileSync(goals, JSON.stringify(ids.map((key, i) => ({ id: key, goal: rows[key]!.goal, redTest: i ? 'red.test.ts' : 'green.test.ts', base: sha, contract: simCellContract(key) }))));
  const preload = join(home, 'host.ts'), tree = join(import.meta.dir, '../../../..');
  writeFileSync(preload, `import { spyOn } from 'bun:test';
    import * as batch from ${JSON.stringify(join(tree, 'src/worker/fleet-batch.ts'))};
    import * as hq from ${JSON.stringify(join(tree, 'src/worker/fleet-hq.ts'))};
    import * as brain from ${JSON.stringify(join(tree, 'src/kit/brain-supply/index.ts'))};
    spyOn(hq, 'liveFleetIdentity').mockReturnValue({ hqIdentity: 'other', hqHost: 'hq', remote: () => false });
    spyOn(batch, 'liveBatchHost').mockReturnValue({ hostname: 'pad-1', cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 60000 });
    spyOn(brain, 'brainReceiptFor').mockImplementation(async q => { console.error('BRAIN ASKED ' + q.what); return { ok: false, refused: 'no brain here', attempts: [] }; });`);
  const cli = await simCli(['fleet', 'batch', '--goals-file', goals, '--json', '--kind', 'child-harness', '--repo', repo], {
    mode: 'spawn', allowPaths: [['fleet', 'batch']], stateRoot: home, configRoot: join(home, 'config'),
    env: { BUN_OPTIONS: `--preload ${preload}`, SIM_ROLE: 'other' },
  });
  assert.ok(cli.stdout.trim().startsWith('{'), `Launcher returned no JSON: expected an envelope, observed ${JSON.stringify(cli.stdout)} ${JSON.stringify(cli.stderr)}`);
  const envelopes = (JSON.parse(cli.stdout) as { envelopes: Array<{ id: string; state: string; summary: string }> }).envelopes;
  const green = envelopes.find(e => e.id === id);
  assert.equal(green?.state, 'done', `Green test did not finish at launch: expected done, observed ${JSON.stringify(green)}`);
  const red = envelopes.find(e => e.id === redId);
  assert.equal(red?.state, 'refused', `Red test did not reach the unavailable brain: expected refused, observed ${JSON.stringify(red)}`);
  const asked = [...cli.stderr.matchAll(/BRAIN ASKED (.*)/g)].flatMap(m => m[1]!.split(',')).sort();
  assert.deepEqual(asked, [redId], `Wrong tests reached the brain: expected ${JSON.stringify([redId])}, observed ${JSON.stringify(asked)}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: rows, pregates: {}, batches: { b: { id: 'b', host: 'synthetic', goals: ids, at, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local', goalKinds: {} } } }));
  const ports = { hosts: () => ['synthetic'], readBatch: () => JSON.stringify({ envelopes }), prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [] } as unknown as ConductorPorts;
  const d = { dir, now: new Date('2026-12-23T00:10:00.000Z'), ports, policy: loadFleetConductorPolicy(), runId: 'sim' };
  const harvested = nodeHarvest(d);
  const after = readLedger(d);
  const actual = [after.goals[id]?.status, after.goals[id]?.greenReceipt, after.goals[id]?.pr ?? null, harvested.queued];
  const expected = ['done', `test green ${sha} 1 pass 0 fail`, null, []];
  assert.deepEqual(actual, expected, `Green test was not closed with evidence and no PR: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
  const redStatus = after.goals[redId]?.status;
  assert.notEqual(redStatus, 'done', `Red test was falsely closed: expected a non-done status, observed ${JSON.stringify(redStatus)}`);
}

// E1 + U1: FU-MAIN-FB1217013E65E4B47C61 is placed again after its first capsule failed,
// and the fleet conductor harvests FU-MAIN-FB1217013E65E4B47C61 with PR #51915 open.
async function verifyConductorRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T12:00:00Z');
  const head = '02bfb3ae7f6fdc492f9de6e5137db713bb247dd3';
  const pr = 51915;
  const report = {
    id: incident,
    kind: 'test',
    ref: 'src/ux-sim/sim-world/ops/fu-main-fb1217013e65e4b47c61.test.ts',
    line: 'test failure',
    by: 'pregate',
    evidence: 'RED on runner discovery / pinned main check',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798027200000,
  };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  const brief = JSON.stringify({ line: report.line, ref: report.ref, evidence: report.evidence, id: report.id, count: report.count });
  const files = [
    'src/ux-sim/sim-world/ops/fu-main-fb1217013e65e4b47c61.ts',
    'src/ux-sim/sim-world/ops/fu-main-fb1217013e65e4b47c61.test.ts',
    'src/ux-sim/worlds/expect/ops/fu-main-fb1217013e65e4b47c61.json',
  ];
  const goal: GoalRow = {
    id,
    version: '0.4.25',
    kind: 'implement',
    world: 'supervisors',
    priority: 'P0',
    title: 'RECOVERY test failure ' + incident,
    done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.',
    route: 'goal',
    external: true,
    why: 'failure-inbox ' + incident,
    status: 'placed',
    host: 'first',
    batch: 'first',
    goal: 'Reproduce first. Failure inbox row: ' + brief,
    contract: simCellContract(id),
    attempts: 0,
    at: now.toISOString(),
    triedHosts: ['first'],
    files,
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
  const sent: BatchGoalRow[] = [];
  const unexpected = () => { throw Error('Unexpected external call'); };
  const ports: ConductorPorts = {
    boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
    pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
    brain: async () => 'Reproduce first.',
    hosts: () => ['second'],
    preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
    readBatch: host => JSON.stringify({
      plan: { slots: { slots: 1 } },
      envelopes: [host === 'first'
        ? { id, state: 'failed', summary: 'test failure — capsule boundary: no envelope written — terminal aborted' }
        : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }],
    }),
    prView: p => p === pr ? { state: 'OPEN', isDraft: false, head } : null,
  };
  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  assert.equal(readLedger(d).goals[id]?.status, 'verified');
  assert.equal(readLedger(d).goals[id]?.cls, 'aborted');
  assert.equal(readLedger(d).goals[id]?.attempts, 1);
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[id]?.host, 'second');
  assert.deepEqual(sent.map(g => g.files), [files]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.match(sent[0]!.goal, /"line":"test failure","ref":"src\/ux-sim\/sim-world\/ops\/fu-main-fb1217013e65e4b47c61\.test\.ts"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-FB1217013E65E4B47C61-PROOF',
  title: 'ops/FU-MAIN-FB1217013E65E4B47C61 probes runner discovery and pinned main, re-places after abort, and harvests with PR #51915 open',
  async run(ctx) {
    const c1 = await verifyC1(ctx);
    await verifyWorkerTestFirst(ctx.universeRoot);
    await verifyClosure(ctx.universeRoot);
    const conductor = await verifyConductorRecovery(ctx.universeRoot);
    ctx.recorder.event('recovery.test-failure', { ...c1, ...conductor });
    return { ok: true };
  },
}];
