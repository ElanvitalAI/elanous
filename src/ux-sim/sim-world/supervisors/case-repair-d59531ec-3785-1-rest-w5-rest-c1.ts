// CASE-REPAIR-D59531EC-3785-1-REST-W5-REST-C1 — A failed test-host health read fails the evidence run instead of disabling its filter
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTestHostHealth, runChecklistEvidence, type ChecklistEvidenceRunDeps } from '../../../cli/release-checklist-read-cli.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'CASE-REPAIR-D59531EC-3785-1-REST-W5-REST-C1';
const VERSION = '0.4.31';
const ITEM = {
  id: CELL,
  title: `${CELL} · 완료 경계 증거 명령: bun test src/cli/release-checklist-read-cli.test.ts`,
  status: 'yellow',
  updatedAt: '2026-12-28T00:00:00.000Z',
  updatedBy: 'simkit',
} as ChecklistItem;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A failed test-host health read fails the evidence run instead of disabling its filter',
  async run(ctx) {
    const fakeDevice = join(ctx.universeRoot, 'fake-host-ledger');
    mkdirSync(fakeDevice, { recursive: true });
    writeFileSync(join(fakeDevice, 'read-me-marker.txt'), 'the health ledger is intentionally absent');
    const missingLedger = join(fakeDevice, 'host-health.json');
    const failedRead = () => JSON.parse(readFileSync(missingLedger, 'utf8')) as never;

    const deliveredPathAppends: string[] = [];
    const deliveredPathDeps: ChecklistEvidenceRunDeps = {
      hqWriteAllowed: () => true,
      readItem: (_version, id) => id === CELL ? ITEM : undefined,
      localHost: () => 'msb1',
      execute: () => ({ status: 0 }),
      log: () => {},
      appendEvidence: (_version, _item, line) => { deliveredPathAppends.push(line); },
      now: () => new Date('2026-12-28T00:00:00.000Z'),
      runId: () => 'run-sim-delivered-path',
      cwd: ctx.universeRoot,
      registryHosts: () => [],
      headSha: () => '0123456789abcdef0123456789abcdef0123456789',
      dispatch: () => { throw new Error('the already-delivered local path must not dispatch'); },
      logDispatch: () => {},
      remoteEventObserved: () => false,
    };
    const deliveredPathResult = runChecklistEvidence(VERSION, CELL, deliveredPathDeps);
    assert.equal(deliveredPathResult.rc, 0);
    assert.equal(deliveredPathResult.evidenceLine !== null, true);
    assert.equal(deliveredPathAppends.length, 1);
    ctx.recorder.event('existing-success-path.pinned', {
      rc: deliveredPathResult.rc,
      evidenceLine: deliveredPathResult.evidenceLine !== null,
      appended: deliveredPathAppends.length,
    });

    let healthError: unknown;
    try { readTestHostHealth(failedRead); } catch (error) { healthError = error; }
    const healthFailure = healthError instanceof Error && healthError.message.startsWith('Failed to read the test-host health ledger');
    assert.equal(healthFailure, true);
    ctx.recorder.event('failed-read.health', { failure: healthFailure, result: 'failure' });

    let dispatches = 0;
    let appended = 0;
    const deps: ChecklistEvidenceRunDeps = {
      hqWriteAllowed: () => true,
      readItem: (_version, id) => id === CELL ? ITEM : undefined,
      localHost: () => 'mshq',
      execute: () => ({ status: 0 }),
      log: () => {},
      appendEvidence: () => { appended += 1; },
      now: () => new Date('2026-12-28T00:00:00.000Z'),
      runId: () => 'run-sim-failed-health-read',
      cwd: ctx.universeRoot,
      registryHosts: () => [],
      hostHealth: () => readTestHostHealth(failedRead),
      headSha: () => '0123456789abcdef0123456789abcdef0123456789',
      dispatch: () => { dispatches += 1; return { kind: 'unreachable', reason: 'dispatch must not run after a failed read' }; },
      logDispatch: () => {},
      remoteEventObserved: () => false,
    };

    let runError: unknown;
    try { runChecklistEvidence(VERSION, CELL, deps); } catch (error) { runError = error; }
    const runFailure = runError instanceof Error && runError.message.startsWith('Failed to read the test-host health ledger');
    const reportedResult = runError instanceof Error ? runError.message : runError;
    const forbiddenOutcome = reportedResult === 0 || reportedResult === 'passed' || reportedResult === 'done';
    assert.equal(forbiddenOutcome, false);
    assert.equal(runFailure, true);
    assert.notEqual(reportedResult, 0);
    assert.notEqual(reportedResult, 'passed');
    assert.notEqual(reportedResult, 'done');
    assert.equal(dispatches, 0);
    assert.equal(appended, 0);
    ctx.recorder.event('failed-read.evidence-run', {
      failure: runFailure,
      reportedResult: typeof reportedResult === 'string' ? reportedResult : String(reportedResult),
      dispatches,
      appended,
    });
    ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1, costUsd: 0, timeMs: 0 });
    return { ok: true };
  },
}];
