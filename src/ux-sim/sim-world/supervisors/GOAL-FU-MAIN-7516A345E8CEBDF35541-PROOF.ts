import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-7516A345E8CEBDF35541';
const incident = '9E0148334120498BBD37-1558';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

// FU-MAIN-7516A345E8CEBDF35541 · RECOVERY test failure 9E0148334120498BBD37-1558 · PR #51318 (85d341d3b9db).
// C1: test/preload-isolation.ts redirects TMPDIR when it falls inside prodInstanceRoot() (e.g. a mission
// worker's ~/.elanous/... temp dir) into <repo>/.elanous-test/tmp-* and writes an empty `{}` package.json
// there so extensionless #!/usr/bin/env node shims using require() do not inherit the root ESM package.json.
// E1: FU-MAIN-7516A345E8CEBDF35541 is placed again after its first capsule failed (terminal aborted, evidence kept).
// U1: The fleet conductor harvests FU-MAIN-7516A345E8CEBDF35541 with PR #51318 open.
export function verifyPreloadNodeShim(root: string): { ok: true } | { ok: false; diff: string } {
  const fakeHome = join(root, 'fake-home');
  const prodTmp = join(fakeHome, '.elanous', 'worker-tmp');
  const fixtureDir = join(root, 'fixture');
  mkdirSync(prodTmp, { recursive: true });
  mkdirSync(fixtureDir, { recursive: true });
  const fixturePath = join(fixtureDir, 'shim.test.ts');
  writeFileSync(
    fixturePath,
    [
      "import { test, expect } from 'bun:test';",
      "import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';",
      "import { spawnSync } from 'node:child_process';",
      "import { tmpdir } from 'node:os';",
      "import { join } from 'node:path';",
      "test('extensionless node shim runs with require()', () => {",
      "  const dir = mkdtempSync(join(tmpdir(), 'node-shim-'));",
      "  const shim = join(dir, 'shim');",
      '  try {',
      "    writeFileSync(shim, '#!/usr/bin/env node\\nconst path = require(\"node:path\");\\nconsole.log(path.basename(\"a/b\"));\\n');",
      '    chmodSync(shim, 0o755);',
      "    const run = spawnSync(shim, [], { encoding: 'utf8' });",
      '    expect(run.status, run.stderr).toBe(0);',
      "    expect(run.stdout.trim()).toBe('b');",
      '  } finally {',
      '    rmSync(dir, { recursive: true, force: true });',
      '  }',
      '});',
      '',
    ].join('\n'),
  );
  const run = spawnSync('bun', ['test', fixturePath], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, HOME: fakeHome, TMPDIR: prodTmp },
  });
  if (run.status === 0) return { ok: true };
  return {
    ok: false,
    diff: `bun test exit ${run.status}\n${(run.stdout ?? '').slice(-2000)}\n${(run.stderr ?? '').slice(-2000)}`,
  };
}

export async function testFailureRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T11:30:00Z');
  const head = '85d341d3b9db9443b1308140629dfb40196bca8a';
  const pr = 51318;
  const report = {
    id: incident,
    kind: 'test',
    ref: 'test/preload-isolation.ts > redirected TMPDIR inside checkout does not break CommonJS #!/usr/bin/env node shims',
    line: 'test failure',
    by: 'pregate:pregate-light-9e0148334120498b',
    evidence: 'pregate-light-9e0148334120498b: RED on base head',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798024400000,
  };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  const brief = JSON.stringify({
    line: report.line,
    ref: report.ref,
    evidence: report.evidence,
    id: report.id,
    count: report.count,
  });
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
    files: ['test/preload-isolation.ts'],
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
  const sent: BatchGoalRow[] = [];
  const unexpected = () => { throw Error('Unexpected external call'); };
  const ports: ConductorPorts = {
    boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
    pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
    brain: async () => 'Reproduce first.', hosts: () => ['second'], preemptible: () => false,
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
  assert.deepEqual(sent.map(g => g.files), [['test/preload-isolation.ts']]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.match(sent[0]!.goal, /"id":"9E0148334120498BBD37-1558"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-7516A345E8CEBDF35541-PROOF',
  title: 'Preload isolation shadows root ESM package.json in redirected TMPDIR, and FU-MAIN-7516A345E8CEBDF35541 is re-placed after abort and harvested with PR #51318 open',
  async run(ctx) {
    const shimResult = verifyPreloadNodeShim(ctx.universeRoot);
    if (!shimResult.ok) {
      return simWorldFailure(shimResult.diff, 'GOAL-FU-MAIN-7516A345E8CEBDF35541-PROOF preload node shim failed');
    }
    ctx.recorder.event('preload-isolation.node-shim', { ok: true });
    ctx.recorder.event('recovery.test-failure', await testFailureRecovery(ctx.universeRoot));
    return { ok: true };
  },
}];
