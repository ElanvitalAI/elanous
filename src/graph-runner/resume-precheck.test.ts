// RUN-RESUME-PRECHECK (0.4.2 P1 · OP #251324 · prerequisite GRAPH-NODE-RESUME) E4 simulation tests:
// 1. Benign new external evidence (within allowed scope) + satisfied prerequisite + matching board edition
//    → resumes existing checkpoint without re-running completed nodes, advances resumePrecheckCursor, and records allow audit entry.
// 2. Blocking external events in the durable run event ledger (cancelled · permission-revoked · destructive-impact · external-publish-impact)
//    → refuses resume BEFORE any node executes (0 re-runs), persisting exact eventId, blockKind, real owner, and resolution timestamp.
// 3. Board/release edition drift (version or commit mismatch) & unmet prerequisite
//    → refuses resume BEFORE any node executes, persisting boardDrift / blockKind / real owner / resolution timestamp.
// 4. Missing, corrupt, or truncated durable event ledger
//    → NEVER inferred as pass; refuses resume with ledger-missing / ledger-corrupt / ledger-sequence-gap and 0 nodes executed.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphEvent } from './graph-events.js';
import { appendGraphRunEvent, graphRunEventLedgerPath, readGraphRunEvents } from './graph-run-event-ledger.js';
import {
  forkGraphRun,
  readGraphRun,
  ResumePrecheckBlockedError,
  runGraph,
} from './runner.js';

const dirs: string[] = [];
function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const FIXED_NOW_ISO = '2026-12-01T09:00:00.000Z';
const FIXED_DUE_ISO = '2026-12-01T10:30:00.000Z';
const EVENT_EMITTED_ISO = '2026-12-01T08:55:00.000Z';

function writePausedRunFixture(workDir: string, countsFile: string): string {
  const graphPath = join(workDir, 'precheck-graph.yaml');
  const recipesPath = join(workDir, 'recipes.yaml');
  const stepScript = join(workDir, 'step.mjs');

  writeFileSync(stepScript, [
    "import { appendFileSync } from 'node:fs';",
    'const [nodeId, countsFile] = process.argv.slice(2);',
    'appendFileSync(countsFile, nodeId + "\\n", "utf8");',
    'const costUsd = nodeId === "step-2" ? 1 : 0;',
    'console.log(JSON.stringify({ outcome: "ok", node: nodeId, costUsd }));',
    '',
  ].join('\n'), 'utf8');

  const visitKey = 'max_' + 'visits';
  const nodeRow = (id: string, kind: string, recipe: string) =>
    `  - { node_id: ${id}, kind: ${kind}, recipe: "${recipe}", ${visitKey}: 1 }`;

  writeFileSync(graphPath, [
    'graph_id: sim-resume-precheck',
    'version: 1',
    'entry_node: step-1',
    'terminal_nodes: [done, failed]',
    'nodes:',
    nodeRow('step-1', 'agent', 'cmd:step1'),
    nodeRow('step-2', 'agent', 'cmd:step2'),
    nodeRow('step-3', 'agent', 'cmd:step3'),
    nodeRow('done', 'gate', 'cmd:step4'),
    nodeRow('failed', 'gate', 'none'),
    'edges:',
    '  - { from: step-1, on: outcome, map: { ok: step-2, fail: failed } }',
    '  - { from: step-2, on: outcome, map: { ok: step-3, fail: failed } }',
    '  - { from: step-3, on: outcome, map: { ok: done, fail: failed } }',
    '',
  ].join('\n'), 'utf8');

  const bunBin = process.execPath;
  writeFileSync(recipesPath, [
    'step1:',
    `  command: "${bunBin} ${stepScript} step-1 ${countsFile}"`,
    'step2:',
    `  command: "${bunBin} ${stepScript} step-2 ${countsFile}"`,
    'step3:',
    `  command: "${bunBin} ${stepScript} step-3 ${countsFile}"`,
    'step4:',
    `  command: "${bunBin} ${stepScript} done ${countsFile}"`,
    '',
  ].join('\n'), 'utf8');

  return graphPath;
}

function readExecCounts(countsFile: string): Record<string, number> {
  if (!existsSync(countsFile)) return {};
  const counts: Record<string, number> = {};
  for (const line of readFileSync(countsFile, 'utf8').split('\n').filter(Boolean)) {
    counts[line] = (counts[line] ?? 0) + 1;
  }
  return counts;
}

async function runUntilPausedAfterStep2(
  graphPath: string,
  stateRoot: string,
  runId: string,
  _countsFile: string,
  boardEdition?: { version?: string; commit?: string },
  input?: { commit: string },
): Promise<{ ledgerPath: string; tailSeq: number }> {
  const res = await runGraph(graphPath, {
    runId,
    quiet: true,
    routeGraphEvents: false,
    budgetUsd: 1,
    ...(input ? { input } : {}),
    ...(boardEdition ? { boardEdition } : {}),
    deps: { root: stateRoot },
  });
  expect(res.status).toBe('paused');
  expect(res.path).toEqual(['step-1', 'step-2']);
  const ledgerPath = graphRunEventLedgerPath(stateRoot, 'sim-resume-precheck', runId);
  expect(existsSync(ledgerPath)).toBe(true);
  const events = readGraphRunEvents(ledgerPath);
  const tailSeq = events.at(-1)!.sequence;
  expect(tailSeq).toBe(res.graphEventSequence!);
  return { ledgerPath, tailSeq };
}

function makeExternalEvent(params: {
  runId: string;
  sequence: number;
  eventId: string;
  type: string;
  data: Record<string, unknown>;
}): GraphEvent {
  return {
    eventId: params.eventId,
    graphId: 'sim-resume-precheck',
    runId: params.runId,
    sequence: params.sequence,
    type: params.type,
    emittedAt: EVENT_EMITTED_ISO,
    source: { kind: 'external', nodeId: 'external-precheck' },
    data: params.data,
  } as unknown as GraphEvent;
}

describe('RUN-RESUME-PRECHECK — pre-resume external events, board drift, and ledger integrity', () => {
  test('fork creates an independent ledger and resumes through precheck', async () => {
    const dir = scratch('fork-precheck-');
    const root = join(dir, 'state');
    mkdirSync(root, { recursive: true });
    const counts = join(dir, 'counts.log');
    const graph = writePausedRunFixture(dir, counts);
    const sourceCommit = '1111111111111111111111111111111111111111';
    const targetCommit = '2222222222222222222222222222222222222222';
    const { ledgerPath } = await runUntilPausedAfterStep2(graph, root, 'source', counts, undefined, { commit: sourceCommit });
    const sourceLedger = readFileSync(ledgerPath, 'utf8');

    const fork = forkGraphRun('sim-resume-precheck', 'source', 'target', targetCommit, {
      root, isAncestor: (from, to) => from === sourceCommit && to === targetCommit,
    });
    expect(fork.graphEventSequence).toBe(1);
    expect(fork.resumePrecheckCursor).toBe(1);
    expect(readGraphRunEvents(graphRunEventLedgerPath(root, 'sim-resume-precheck', 'target'))).toMatchObject([{
      eventId: 'sim-resume-precheck:target:1', sequence: 1, type: 'graph-fork',
      data: { forkedFromRunId: 'source', forkedFromCommit: sourceCommit, forkedToCommit: targetCommit },
    }]);
    const resumed = await runGraph(graph, {
      resumeRunId: 'target', budgetUsd: 10, quiet: true, routeGraphEvents: false,
      resumePrecheck: { now: () => new Date(FIXED_NOW_ISO) }, deps: { root },
    });
    expect(resumed.status).toBe('done');
    expect(resumed.resumePrechecks?.[0]).toMatchObject({ verdict: 'allow', ledgerPresent: true });
    expect(readExecCounts(counts)).toEqual({ 'step-1': 1, 'step-2': 1, 'step-3': 1, done: 1 });
    expect(readFileSync(ledgerPath, 'utf8')).toBe(sourceLedger);
    expect(readGraphRun('sim-resume-precheck', 'source', root).status).toBe('paused');
  });

  test('E4: benign within-scope external evidence + matching board edition resumes existing checkpoint without re-running completed nodes', async () => {
    const dir = scratch('resume-precheck-allow-');
    const stateRoot = join(dir, 'state');
    mkdirSync(stateRoot, { recursive: true });
    const countsFile = join(dir, 'counts.log');
    const graphPath = writePausedRunFixture(dir, countsFile);
    const runId = 'precheck-allow-1';

    const { ledgerPath, tailSeq } = await runUntilPausedAfterStep2(graphPath, stateRoot, runId, countsFile, {
      version: '0.4.2',
      commit: '1111111111111111111111111111111111111111',
    });

    // Append benign new evidence that does not change allowed scope.
    appendGraphRunEvent(ledgerPath, makeExternalEvent({
      runId,
      sequence: tailSeq + 1,
      eventId: 'ext-evidence-001',
      type: 'external.evidence',
      data: { note: 'upstream audit green', changesAllowedScope: false },
    }));

    const resumed = await runGraph(graphPath, {
      resumeRunId: runId,
      budgetUsd: 10,
      quiet: true,
      routeGraphEvents: false,
      resumePrecheck: {
        now: () => new Date(FIXED_NOW_ISO),
        board: {
          currentVersion: '0.4.2',
          currentCommit: '1111111111111111111111111111111111111111',
          prerequisiteSatisfied: true,
          prerequisiteId: 'GRAPH-NODE-RESUME',
        },
      },
      deps: { root: stateRoot },
    });

    expect(resumed.status).toBe('done');
    expect(resumed.path).toEqual(['step-1', 'step-2', 'step-3', 'done']);
    expect(readExecCounts(countsFile)).toEqual({ 'step-1': 1, 'step-2': 1, 'step-3': 1, done: 1 });
    expect(resumed.resumePrecheckCursor).toBe(tailSeq + 1);
    expect(resumed.resumeBlocked).toBeUndefined();
    expect(resumed.resumePrechecks).toHaveLength(1);
    expect(resumed.resumePrechecks![0]).toMatchObject({
      verdict: 'allow',
      ledgerPresent: true,
      cursor: tailSeq + 1,
      allowedEventIds: ['ext-evidence-001'],
    });
  });

  test('E4: external cancel, permission revocation, destructive impact, and external-publish impact each block resume with exact eventId, owner, deadline, and 0 re-runs', async () => {
    const cases = [
      {
        name: 'cancelled',
        type: 'run.cancelled',
        eventId: 'ext-cancel-401',
        expectedKind: 'cancelled',
        owner: 'OP',
        reason: 'OP cancelled superseded run',
      },
      {
        name: 'permission-revoked',
        type: 'permission.revoked',
        eventId: 'ext-revoke-402',
        expectedKind: 'permission-revoked',
        owner: 'JUD',
        reason: 'approval authority revoked before step-3',
      },
      {
        name: 'destructive-impact',
        type: 'external.destructive',
        eventId: 'ext-destruct-403',
        expectedKind: 'destructive-impact',
        owner: 'TC',
        reason: 'destructive target mutation detected',
      },
      {
        name: 'external-publish-impact',
        type: 'external.published',
        eventId: 'ext-publish-404',
        expectedKind: 'external-publish-impact',
        owner: 'RELEASE-ROCKET',
        reason: 'external artifact already published for target version',
      },
    ] as const;

    for (const c of cases) {
      const dir = scratch(`resume-precheck-${c.name}-`);
      const stateRoot = join(dir, 'state');
      mkdirSync(stateRoot, { recursive: true });
      const countsFile = join(dir, 'counts.log');
      const graphPath = writePausedRunFixture(dir, countsFile);
      const runId = `precheck-block-${c.name}`;

      const { ledgerPath, tailSeq } = await runUntilPausedAfterStep2(graphPath, stateRoot, runId, countsFile);
      appendGraphRunEvent(ledgerPath, makeExternalEvent({
        runId,
        sequence: tailSeq + 1,
        eventId: c.eventId,
        type: c.type,
        data: { reason: c.reason, owner: c.owner, deadlineAt: FIXED_DUE_ISO },
      }));

      let caught: unknown;
      try {
        await runGraph(graphPath, {
          resumeRunId: runId,
          budgetUsd: 10,
          quiet: true,
          routeGraphEvents: false,
          resumePrecheck: { now: () => new Date(FIXED_NOW_ISO) },
          deps: { root: stateRoot },
        });
      } catch (err) {
        caught = err;
      }

      expect(caught, c.name).toBeInstanceOf(ResumePrecheckBlockedError);
      const err = caught as ResumePrecheckBlockedError;
      expect(err.precheck).toMatchObject({
        verdict: 'blocked',
        blockKind: c.expectedKind,
        blockingEventId: c.eventId,
        blockingEventAt: EVENT_EMITTED_ISO,
        blockingEventSequence: tailSeq + 1,
        owner: c.owner,
        deadlineAt: FIXED_DUE_ISO,
        reason: c.reason,
      });

      // Zero new nodes executed; persisted run state records exact block summary.
      expect(readExecCounts(countsFile)).toEqual({ 'step-1': 1, 'step-2': 1 });
      const persisted = readGraphRun('sim-resume-precheck', runId, stateRoot);
      expect(persisted.resumeBlocked).toMatchObject({
        blockKind: c.expectedKind,
        eventId: c.eventId,
        eventAt: EVENT_EMITTED_ISO,
        sequence: tailSeq + 1,
        owner: c.owner,
        deadlineAt: FIXED_DUE_ISO,
        reason: c.reason,
      });
      expect(persisted.resumePrecheckCursor).toBeUndefined();
    }
  });

  test('E4: board/edition drift and unmet prerequisite block resume before any node executes', async () => {
    const dir = scratch('resume-precheck-drift-');
    const stateRoot = join(dir, 'state');
    mkdirSync(stateRoot, { recursive: true });
    const countsFile = join(dir, 'counts.log');
    const graphPath = writePausedRunFixture(dir, countsFile);
    const runId = 'precheck-drift-1';

    await runUntilPausedAfterStep2(graphPath, stateRoot, runId, countsFile, {
      version: '0.4.2',
      commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    });

    // 1. Board version drift blocks resume.
    let driftErr: unknown;
    try {
      await runGraph(graphPath, {
        resumeRunId: runId,
        budgetUsd: 10,
        quiet: true,
        routeGraphEvents: false,
        resumePrecheck: {
          now: () => new Date(FIXED_NOW_ISO),
          board: {
            currentVersion: '0.4.3',
            currentCommit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            owner: 'BRD',
            deadlineAt: FIXED_DUE_ISO,
          },
        },
        deps: { root: stateRoot },
      });
    } catch (err) {
      driftErr = err;
    }
    expect(driftErr).toBeInstanceOf(ResumePrecheckBlockedError);
    expect((driftErr as ResumePrecheckBlockedError).precheck).toMatchObject({
      verdict: 'blocked',
      blockKind: 'board-drift',
      owner: 'BRD',
      deadlineAt: FIXED_DUE_ISO,
      boardDrift: {
        expectedVersion: '0.4.2',
        currentVersion: '0.4.3',
        expectedCommit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        currentCommit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      },
    });
    expect(readExecCounts(countsFile)).toEqual({ 'step-1': 1, 'step-2': 1 });

    // 2. Unmet prerequisite blocks resume.
    let prereqErr: unknown;
    try {
      await runGraph(graphPath, {
        resumeRunId: runId,
        budgetUsd: 10,
        quiet: true,
        routeGraphEvents: false,
        resumePrecheck: {
          now: () => new Date(FIXED_NOW_ISO),
          board: {
            currentVersion: '0.4.2',
            currentCommit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            prerequisiteSatisfied: false,
            prerequisiteId: 'GRAPH-NODE-RESUME',
            owner: 'OP',
            deadlineAt: FIXED_DUE_ISO,
          },
        },
        deps: { root: stateRoot },
      });
    } catch (err) {
      prereqErr = err;
    }
    expect(prereqErr).toBeInstanceOf(ResumePrecheckBlockedError);
    expect((prereqErr as ResumePrecheckBlockedError).precheck).toMatchObject({
      verdict: 'blocked',
      blockKind: 'prerequisite-unmet',
      owner: 'OP',
      deadlineAt: FIXED_DUE_ISO,
    });
    expect(readExecCounts(countsFile)).toEqual({ 'step-1': 1, 'step-2': 1 });
  });

  test('E4: missing, corrupt, or truncated durable event ledger is NEVER inferred as pass', async () => {
    // 1. Missing ledger file.
    const dirMissing = scratch('resume-precheck-missing-');
    const rootMissing = join(dirMissing, 'state');
    mkdirSync(rootMissing, { recursive: true });
    const countsMissing = join(dirMissing, 'counts.log');
    const graphMissing = writePausedRunFixture(dirMissing, countsMissing);
    const { ledgerPath: missingLedgerPath } = await runUntilPausedAfterStep2(graphMissing, rootMissing, 'precheck-missing-1', countsMissing);
    unlinkSync(missingLedgerPath);

    let missingErr: unknown;
    try {
      await runGraph(graphMissing, {
        resumeRunId: 'precheck-missing-1',
        quiet: true,
        routeGraphEvents: false,
        resumePrecheck: { now: () => new Date(FIXED_NOW_ISO), defaultOwner: 'TC', defaultDeadlineAt: FIXED_DUE_ISO },
        deps: { root: rootMissing },
      });
    } catch (err) {
      missingErr = err;
    }
    expect(missingErr).toBeInstanceOf(ResumePrecheckBlockedError);
    expect((missingErr as ResumePrecheckBlockedError).precheck).toMatchObject({
      verdict: 'blocked',
      blockKind: 'ledger-missing',
      ledgerPresent: false,
      owner: 'TC',
      deadlineAt: FIXED_DUE_ISO,
    });
    expect(readExecCounts(countsMissing)).toEqual({ 'step-1': 1, 'step-2': 1 });

    // 2. Corrupt ledger JSON.
    const dirCorrupt = scratch('resume-precheck-corrupt-');
    const rootCorrupt = join(dirCorrupt, 'state');
    mkdirSync(rootCorrupt, { recursive: true });
    const countsCorrupt = join(dirCorrupt, 'counts.log');
    const graphCorrupt = writePausedRunFixture(dirCorrupt, countsCorrupt);
    const { ledgerPath: corruptLedgerPath } = await runUntilPausedAfterStep2(graphCorrupt, rootCorrupt, 'precheck-corrupt-1', countsCorrupt);
    writeFileSync(corruptLedgerPath, '{"bad": true\n', 'utf8');

    let corruptErr: unknown;
    try {
      await runGraph(graphCorrupt, {
        resumeRunId: 'precheck-corrupt-1',
        quiet: true,
        routeGraphEvents: false,
        resumePrecheck: { now: () => new Date(FIXED_NOW_ISO), defaultOwner: 'OP', defaultDeadlineAt: FIXED_DUE_ISO },
        deps: { root: rootCorrupt },
      });
    } catch (err) {
      corruptErr = err;
    }
    expect(corruptErr).toBeInstanceOf(ResumePrecheckBlockedError);
    expect((corruptErr as ResumePrecheckBlockedError).precheck).toMatchObject({
      verdict: 'blocked',
      blockKind: 'ledger-corrupt',
      ledgerPresent: true,
      owner: 'OP',
      deadlineAt: FIXED_DUE_ISO,
    });
    expect(readExecCounts(countsCorrupt)).toEqual({ 'step-1': 1, 'step-2': 1 });

    // 3. Truncated ledger behind saved checkpoint graphEventSequence.
    const dirTrunc = scratch('resume-precheck-trunc-');
    const rootTrunc = join(dirTrunc, 'state');
    mkdirSync(rootTrunc, { recursive: true });
    const countsTrunc = join(dirTrunc, 'counts.log');
    const graphTrunc = writePausedRunFixture(dirTrunc, countsTrunc);
    const { ledgerPath: truncLedgerPath } = await runUntilPausedAfterStep2(graphTrunc, rootTrunc, 'precheck-trunc-1', countsTrunc);
    const firstLine = readFileSync(truncLedgerPath, 'utf8').split('\n')[0]!;
    writeFileSync(truncLedgerPath, `${firstLine}\n`, 'utf8');

    let truncErr: unknown;
    try {
      await runGraph(graphTrunc, {
        resumeRunId: 'precheck-trunc-1',
        quiet: true,
        routeGraphEvents: false,
        resumePrecheck: { now: () => new Date(FIXED_NOW_ISO), defaultOwner: 'OP', defaultDeadlineAt: FIXED_DUE_ISO },
        deps: { root: rootTrunc },
      });
    } catch (err) {
      truncErr = err;
    }
    expect(truncErr).toBeInstanceOf(ResumePrecheckBlockedError);
    expect((truncErr as ResumePrecheckBlockedError).precheck).toMatchObject({
      verdict: 'blocked',
      blockKind: 'ledger-sequence-gap',
      ledgerPresent: true,
      owner: 'OP',
      deadlineAt: FIXED_DUE_ISO,
    });
    expect(readExecCounts(countsTrunc)).toEqual({ 'step-1': 1, 'step-2': 1 });
  });
});
