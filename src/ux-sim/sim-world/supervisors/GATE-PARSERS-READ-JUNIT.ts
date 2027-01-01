import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ratchetTestTimeoutEvidence } from '../../../kit/gate-desk/ratchet-timeout.js';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePregate, readLedger, type ConductorDeps, type PregateRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { buildGateBaselineReport } from '../../../self-implement/gate-baseline.js';
import { parseFailures } from '../../../../scripts/release-loop/gate-diff.js';
import type { SimWorldScenario } from '../types.js';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-PARSERS-READ-JUNIT',
  title: 'Both gate parsers judge from JUnit XML without text closing-list heuristics and preserve same-name same-time failures across files',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'gate-parsers-read-junit');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-22T12:00:00Z');
    const head = 'ab123456789abcdef0123456789abcdef0123456';

    // 1) Real entrance: nodePregate -> classifyPregateRed -> onlyBunTimeouts -> parseFailureAttempts(..., junit)
    const inner = '1 tests failed:\n(fail) saves [1ms]\n\n 1 fail\nRan 1 test across 1 file. [1ms]\n';
    const focusedRaw = `src/a.test.ts:\n(fail) saves [1ms]\n  ^ this test timed out after 1ms.\nsrc/b.test.ts:\n${inner}(fail) saves [1ms]\n  ^ this test timed out after 1ms.\n\n 2 fail\nRan 2 tests across 2 files. [2ms]\n`;
    const timeoutJunit = '<testsuites>'
      + '<testsuite name="src/a.test.ts" file="src/a.test.ts"><testcase name="saves" file="src/a.test.ts" time="0.001"><failure type="TimeoutError" message="test timed out"/></testcase></testsuite>'
      + '<testsuite name="src/b.test.ts" file="src/b.test.ts"><testcase name="saves" file="src/b.test.ts" time="0.001"><failure type="TimeoutError" message="test timed out"/></testcase></testsuite>'
      + '</testsuites>';
    const receiptPath = '/worker/pregate/525/receipt.json';
    const receipt = JSON.stringify({
      pr: 525, head, status: 'RED', failure: 'FOCUSED_NEW_FAILURE',
      steps: [{ name: 'focused', exit: 1 }, { name: 'baseline-focused', exit: 0 }],
      rawSha256: { 'focused.raw': sha(focusedRaw), 'focused.junit.xml': sha(timeoutJunit) },
    });
    const pregates: Record<string, PregateRow> = {
      '525': { pr: 525, head, state: 'running', cell: null, world: null, version: '0.4.25', host: 'gate-a', tried: ['gate-a'], requeues: 0, at: now.toISOString(), startedAt: now.toISOString() },
    };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates }));
    const d: ConductorDeps = {
      dir, now, runId: 'sim-gate-parsers-read-junit', policy: loadFleetConductorPolicy(),
      ports: {
        hosts: () => ['gate-a'],
        pregatePoll: () => ({ rc: 1, lastLine: JSON.stringify({ status: 'RED', head, receipt: receiptPath, receiptSha256: sha(receipt) }) }),
        pregateRedEvidence: () => ({ receipt, focused: focusedRaw, focusedJunit: timeoutJunit }),
        pregateStart: () => ({ ok: true, detail: 'started' }),
        prView: () => ({ state: 'OPEN', isDraft: true, head }),
        addPregateRepair: () => { throw new Error('timeout-only pregate RED must requeue, not add repair'); },
        boards: () => ['0.4.25'], boardList: () => [], boardSet: () => false, throughput: () => ({ lands: 0, target: 0 }),
        brain: async () => null, accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => ({ ok: false, detail: 'unused' }), readBatch: () => null, prReady: () => false, mail: () => false,
      },
    };
    nodePregate(d);
    const ledger = readLedger(d);

    // 2) Real entrance: buildGateBaselineReport (self-implement/gate-baseline) with JUnit on both sides
    const assertWorktreeLog = `src/a.test.ts:\n(fail) saves [1ms]\nsrc/b.test.ts:\n${inner}(fail) saves [1ms]\n`;
    const assertWorktreeJunit = '<testsuites>'
      + '<testsuite name="src/a.test.ts" file="src/a.test.ts"><testcase name="saves" file="src/a.test.ts" time="0.001"><failure type="AssertionError" message="expected 1 to be 2"/></testcase></testsuite>'
      + '<testsuite name="src/b.test.ts" file="src/b.test.ts"><testcase name="saves" file="src/b.test.ts" time="0.001"><failure type="AssertionError" message="expected 1 to be 2"/></testcase></testsuite>'
      + '</testsuites>';
    const report = buildGateBaselineReport(
      assertWorktreeLog,
      {
        status: 'test-fail',
        log: 'base failed',
        output: 'src/a.test.ts:\n(fail) saves [1ms]\n',
        passedTestEvidence: {
          status: 'available',
          tests: [{ file: 'src/b.test.ts', name: 'src/b.test.ts > saves' }],
          testCases: [
            { file: 'src/a.test.ts', name: 'src/a.test.ts > saves' },
            { file: 'src/b.test.ts', name: 'src/b.test.ts > saves' },
          ],
        },
      },
      undefined,
      0,
      () => true,
      assertWorktreeJunit,
    );

    const parsedIds = parseFailures(assertWorktreeLog, assertWorktreeJunit);
    const timeoutRaw = 'src/a.test.ts:\n(fail) saves [1ms]\n  ^ this test timed out after 1ms.\nsrc/b.test.ts:\n'
      + inner + '(fail) saves [1ms]\n  ^ this test timed out after 1ms.\n';
    const timeoutEvidence = ratchetTestTimeoutEvidence(timeoutRaw, ['src/a.test.ts > saves', 'src/b.test.ts > saves'], timeoutJunit);
    const noMissingJunitEvidence = ratchetTestTimeoutEvidence(timeoutRaw, ['src/a.test.ts > saves', 'src/b.test.ts > saves'], '');
    const search = spawnSync('git', ['grep', '-n', 'closing' + 'ListRows', '--', '.'], { encoding: 'utf8' });
    const helperAbsent = search.status === 1;
    const got = {
      pregateState: ledger.pregates['525']?.state,
      pregateTimeoutRetry: ledger.pregates['525']?.timeoutRetry ?? false,
      parsedIds,
      timeoutEvidence,
      noMissingJunitEvidence,
      helperAbsent,
      introduced: report.failures.filter(f => f.attribution === 'introduced').map(f => f.name),
      preexisting: report.failures.filter(f => f.attribution === 'preexisting').map(f => f.name),
    };
    const expected = {
      pregateState: 'queued',
      pregateTimeoutRetry: true,
      parsedIds: ['src/a.test.ts > saves', 'src/b.test.ts > saves'],
      timeoutEvidence: ['src/a.test.ts > saves (0.001s; limit 0.001s)', 'src/b.test.ts > saves (0.001s; limit 0.001s)'],
      noMissingJunitEvidence: [],
      helperAbsent: true,
      introduced: ['src/b.test.ts > saves'],
      preexisting: ['src/a.test.ts > saves'],
    };
    ctx.recorder.event('gate-parsers-read-junit', got);
    return JSON.stringify(got) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, reason: 'JUnit parser attribution differed', diff: `expected ${JSON.stringify(expected)} got ${JSON.stringify(got)}` };
  },
}];
