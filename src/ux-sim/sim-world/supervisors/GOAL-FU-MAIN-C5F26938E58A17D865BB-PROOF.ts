import { strict as assert } from 'node:assert';
import { spawnSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { passesNow } from '../../../worker/already-green.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-C5F26938E58A17D865BB';
const file = 'scripts/ci-typecheck-changed.test.ts';
const name = 'root 설정이 낸 PWA 진단은 PWA 설정 결과로만 판정한다';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-C5F26938E58A17D865BB-PROOF',
  title: 'The named regression runs, a failed capsule is replaced, and an open repair PR is harvested',
  async run(ctx) {
    // This is a targeted regression measurement, not a claim that the entire test file is green.
    const repo = join(import.meta.dir, '../../../..');
    const result = spawnSync(process.execPath, ['test', file, '--test-name-pattern', name], { cwd: repo, encoding: 'utf8', timeout: 60_000 });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 0, output);
    assert.match(output, /\b1 pass\b/);
    assert.match(output, /\b0 fail\b/);
    // The production test-first door must not turn a red or empty result into a green receipt.
    const sample = join(ctx.universeRoot, 'fixture.test.ts');
    writeFileSync(sample, "import {test, expect} from 'bun:test'; test('red', () => expect(1).toBe(2));\n");
    const run = (argv: readonly string[]) => spawn(argv[0]!, argv.slice(1), { cwd: ctx.universeRoot, stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(await passesNow('fixture.test.ts', run, AbortSignal.timeout(30_000)), null);
    writeFileSync(join(ctx.universeRoot, 'green.test.ts'), "import {test, expect} from 'bun:test'; test('green', () => expect(1).toBe(1));\n");
    writeFileSync(join(ctx.universeRoot, 'empty.test.ts'), "import {test} from 'bun:test';\n");
    assert.equal(await passesNow('green.test.ts', run, AbortSignal.timeout(30_000)), 1);
    assert.equal(await passesNow('empty.test.ts', run, AbortSignal.timeout(30_000)), null);

    const root = join(ctx.universeRoot, 'conductor-state');
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T12:00:00Z');
    const incident = 'B82DD15F9290F28D1D19-2581';
    const pr = 51915; // simulated external PR, not a claim about this task's actual delivery
    const head = '02bfb3ae7f6fdc492f9de6e5137db713bb247dd3';
    const report = { id: incident, kind: 'test', ref: file, line: `${file} > runGate — 설정별 변경 파일 소유권 > ${name}`, by: 'pregate', evidence: '', status: 'routed', cell: id, goalId: id, count: 1, submitted: now.getTime() };
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
    const files = [file];
    const goal: GoalRow = { id, version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0', title: `RECOVERY test failure ${incident}`, done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.', route: 'goal', external: true, why: `failure-inbox ${incident}`, status: 'placed', host: 'first', batch: 'first', goal: `Reproduce first. Failure inbox row: ${JSON.stringify({ line: report.line, ref: file, evidence: '', id: incident, count: 1 })}`, contract: simCellContract(id), attempts: 0, at: now.toISOString(), triedHosts: ['first'], files };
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
      readBatch: host => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [host === 'first'
        ? { id, state: 'failed', summary: 'test failure — capsule boundary: no envelope written — terminal aborted' }
        : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }] }),
      prView: p => p === pr ? { state: 'OPEN', isDraft: false, head } : null,
    };
    const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
    nodeHarvest(d); nodeAutopsy(d);
    assert.equal(readLedger(d).goals[id]?.status, 'verified');
    assert.equal(readLedger(d).goals[id]?.attempts, 1);
    await nodeWrite(d); nodeVerify(d);
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.equal(readLedger(d).goals[id]?.host, 'second');
    assert.deepEqual(sent.map(g => g.files), [files]);
    assert.ok(sent[0]!.goal.includes(name));
    assert.deepEqual(nodeHarvest(d).queued, [pr]);
    assert.equal(readLedger(d).goals[id]?.pr, pr);
    assert.equal(readLedger(d).goals[id]?.status, 'done');
    ctx.recorder.event('recovery.test-failure', { namedTest: 'passed', failedTestReceipt: null, replacementHost: 'second', simulatedOpenPr: pr });
    return { ok: true };
  },
}];
