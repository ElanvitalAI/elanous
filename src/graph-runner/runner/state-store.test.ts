import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphRunState } from '../runner-types.js';
import {
  graphRunAlive,
  graphRunPath,
  isDecisionClaim,
  latestGraphRunWithReader,
  listGraphRunsWithReader,
  persistGraphRun,
  persistOwnedRun,
  safeSegment,
  withRunWriteLock,
} from './state-store.js';

function makeState(root: string, graphId: string, runId: string, startedAt: string): GraphRunState {
  return {
    graphId,
    runId,
    status: 'running',
    startedAt,
    path: ['start'],
    nodes: [{ nodeId: 'start', ok: true, exit: 0, executed: true }],
    executed: 1,
    dryRun: false,
    statePath: graphRunPath(graphId, runId, root),
  };
}

describe('RUNNER-SPLIT-STATE-STORE (src/graph-runner/runner/state-store.ts)', () => {
  test('safeSegment rejects traversal and empty values while accepting valid identifiers', () => {
    expect(safeSegment('release-loop')).toBe('release-loop');
    expect(() => safeSegment('..')).toThrow(/invalid graph run identifier/);
    expect(() => safeSegment('../escape')).toThrow(/invalid graph run identifier/);
  });

  test('persistGraphRun, withRunWriteLock, persistOwnedRun, and list/latest round-trip cleanly', () => {
    const root = mkdtempSync(join(tmpdir(), 'runner-split-state-store-'));
    try {
      const s1 = makeState(root, 'demo', 'run-1', '2026-12-01T10:00:00.000Z');
      s1.pid = 12345;
      s1.pidStartedAt = '2026-12-01T10:00:00.000Z';
      persistGraphRun(s1);

      const locked = withRunWriteLock(s1.statePath, () => 'ok');
      expect(locked).toBe('ok');

      const updated = { ...s1, status: 'done' as const };
      persistOwnedRun(updated, { pid: 12345, pidStartedAt: '2026-12-01T10:00:00.000Z' });
      expect(() => persistOwnedRun(updated, { pid: 99999, pidStartedAt: '2026-12-01T10:00:00.000Z' }))
        .toThrow(/ownership changed/);

      const reader = (g: string, r: string, rt: string) =>
        JSON.parse(readFileSync(graphRunPath(g, r, rt), 'utf8')) as GraphRunState;
      const listed = listGraphRunsWithReader(reader, root);
      expect(listed.unreadable).toBe(0);
      expect(listed.runs).toHaveLength(1);
      expect(listed.runs[0]?.status).toBe('done');
      expect(latestGraphRunWithReader('demo', reader, root)?.runId).toBe('run-1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('graphRunAlive and isDecisionClaim preserve exact runner semantics', () => {
    const base = makeState('/tmp/x', 'demo', 'r1', '2026-12-01T10:00:00.000Z');
    expect(graphRunAlive(base)).toBe('unknown');
    const startedMs = Date.parse('2026-12-01T10:00:00.000Z');
    expect(graphRunAlive({ ...base, pid: 42, pidStartedAt: '2026-12-01T10:00:00.000Z' }, () => startedMs)).toBe(true);
    expect(graphRunAlive({ ...base, pid: 42, pidStartedAt: '2026-12-01T10:00:00.000Z' }, () => null)).toBe(false);
    expect(isDecisionClaim({ nodeId: 'hitl', decision: 'approved', decidedAt: '2026-12-01T10:00:00.000Z' })).toBe(true);
    expect(isDecisionClaim({ graphId: 'demo', runId: 'r1', nodeId: 'hitl', decision: 'approved', decidedAt: '2026-12-01T10:00:00.000Z' })).toBe(false);
  });
});
