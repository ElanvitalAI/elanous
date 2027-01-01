import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { forkGraphRun, manageGraphRun } from '../runner.js';
import { graphRunEventLedgerPath, readGraphRunEvents } from '../graph-run-event-ledger.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphRunState } from '../runner-types.js';
import {
  graphRunAlive,
  graphRunPath,
  findGraphRunWithReader,
  lookupGraphRunsWithReader,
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

test('persist, fork, stop and destroy each move the containing folder mtime', () => {
  const root = mkdtempSync(join(tmpdir(), 'run-writer-mtime-'));
  try {
    const state = { ...makeState(root, 'demo', 'original', '2026-01-01T00:00:00.000Z'), pid: 0 };
    const dir = join(root, 'graph-runs', 'demo');
    persistGraphRun(state);
    const changed = (write: () => void) => {
      utimesSync(dir, 1, 1);
      const before = statSync(dir).mtimeMs;
      write();
      expect(statSync(dir).mtimeMs).toBeGreaterThan(before);
    };
    changed(() => persistGraphRun(state));
    changed(() => manageGraphRun('demo', 'original', 'stop', root));
    const failed = { ...state, status: 'failed' as const, input: { commit: 'a'.repeat(40) } };
    persistGraphRun(failed);
    changed(() => forkGraphRun('demo', 'original', 'fork', 'b'.repeat(40), { root, isAncestor: () => true }));
    changed(() => manageGraphRun('demo', 'fork', 'destroy', root));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('fork rolls back a failed state write and the same id can be retried', () => {
  const root = mkdtempSync(join(tmpdir(), 'fork-failed-write-'));
  try {
    const source = { ...makeState(root, 'demo', 'original', '2026-01-01T00:00:00.000Z'),
      status: 'failed' as const, input: { commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } };
    persistGraphRun(source);
    writeFileSync(`${source.statePath}.graph`, 'graph');
    const target = graphRunPath('demo', 'fork', root);
    const ledger = graphRunEventLedgerPath(root, 'demo', 'fork');
    const blocker = `${target}.${process.pid}.tmp`;
    mkdirSync(blocker);
    const fork = () => forkGraphRun('demo', 'original', 'fork', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', { root, isAncestor: () => true });
    expect(fork).toThrow();
    expect(existsSync(ledger)).toBe(false);
    expect(existsSync(target)).toBe(false);
    expect(existsSync(`${target}.graph`)).toBe(false);
    rmSync(blocker, { recursive: true });
    expect(fork().status).toBe('paused');
    expect(readGraphRunEvents(ledger)).toMatchObject([{ sequence: 1, type: 'graph-fork' }]);
    expect(readFileSync(`${target}.graph`, 'utf8')).toBe('graph');
    expect(fork).toThrow('fork run already exists');
    expect(JSON.parse(readFileSync(source.statePath, 'utf8')).status).toBe('failed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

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

  test('named lookup shares listing validation and handles invalid or missing names', () => {
    const root = mkdtempSync(join(tmpdir(), 'named-run-'));
    try {
      const state = makeState(root, 'demo', 'r.decision', '2026-12-01T10:00:00.000Z');
      persistGraphRun(state);
      let reads = 0;
      const reader = (_g: string, _r: string, _root: string, raw?: string) => {
        reads++;
        if (raw === undefined) throw new Error('expected existing bytes');
        return JSON.parse(raw) as GraphRunState;
      };
      expect(findGraphRunWithReader('demo', 'r.decision', reader, root)?.runId).toBe('r.decision');
      expect(reads).toBe(1);
      expect(findGraphRunWithReader('demo', '../bad', reader, root)).toBeNull();
      expect(findGraphRunWithReader('demo', 'missing', reader, root)).toBeNull();
      writeFileSync(state.statePath, '{broken');
      expect(findGraphRunWithReader('demo', 'r.decision', reader, root)).toBeNull();
      expect(listGraphRunsWithReader(reader, root).unreadable).toBe(1);
      writeFileSync(state.statePath, JSON.stringify({ ...state, runId: 'other' }));
      expect(findGraphRunWithReader('demo', 'r.decision', reader, root)).toBeNull();
      expect(listGraphRunsWithReader(reader, root).unreadable).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('scoped lookup preserves exact precedence, ambiguity and scoped unreadable counts', () => {
    const root = mkdtempSync(join(tmpdir(), 'scoped-runs-'));
    try {
      for (const [graph, id] of [['one', 'run'], ['two', 'run'], ['one', 'run-long'], ['two', 'next-a'], ['one', 'next-b'], ['other', 'unrelated']]) {
        persistGraphRun(makeState(root, graph!, id!, '2026-12-01T10:00:00.000Z'));
      }
      const bad = makeState(root, 'other', 'next-bad', '2026-12-01T10:00:00.000Z');
      persistGraphRun(bad);
      writeFileSync(bad.statePath, '{broken');
      const seen: string[] = [];
      const reader = (graph: string, id: string, _root: string, raw?: string) => {
        seen.push(`${graph}/${id}`);
        return JSON.parse(raw!) as GraphRunState;
      };
      const exact = lookupGraphRunsWithReader(reader, root, { runId: 'run', prefix: true });
      expect(exact.runs.map(r => `${r.graphId}/${r.runId}`)).toEqual(['one/run', 'two/run']);
      expect(exact.unreadable).toBe(0);
      expect(seen.sort()).toEqual(['one/run', 'two/run']);
      seen.length = 0;
      const prefix = lookupGraphRunsWithReader(reader, root, { runId: 'next', prefix: true });
      expect(prefix.runs.map(r => `${r.graphId}/${r.runId}`)).toEqual(['one/next-b', 'two/next-a']);
      expect(prefix.unreadable).toBe(1);
      expect(seen.sort()).toEqual(['one/next-b', 'two/next-a']);
      seen.length = 0;
      const scoped = lookupGraphRunsWithReader(reader, root, { graphId: 'one' });
      expect(scoped.runs.map(r => r.runId)).toEqual(['next-b', 'run', 'run-long']);
      expect(scoped.unreadable).toBe(0);
      expect(seen.every(name => name.startsWith('one/'))).toBe(true);
      const all = listGraphRunsWithReader(reader, root);
      expect(scoped.runs).toEqual(all.runs.filter(r => r.graphId === 'one'));
      expect(all.unreadable).toBe(1);
      expect(lookupGraphRunsWithReader(reader, root, { runId: '../bad', prefix: true })).toEqual({ runs: [], unreadable: 0 });
    } finally { rmSync(root, { recursive: true, force: true }); }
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

  // WIN-GRAPH-RUN-LOCK-NO-RIGHT: 12-24, a Windows person without the right to make links got EPERM at every graph check.
  const windowsWithoutTheRight = {
    platform: 'win32',
    symlink(target: string, path: string, type: 'dir' | 'junction') {
      if (type !== 'junction') throw Object.assign(new Error(`EPERM: operation not permitted, symlink '${target}' -> '${path}'`), { code: 'EPERM' });
      symlinkSync(target, path, 'junction');
    },
  };

  test('on Windows the lock needs no right to make links, and leaves nothing behind', () => {
    const root = mkdtempSync(join(tmpdir(), 'run-lock-win-'));
    try {
      const file = join(root, 'run.json');
      expect(withRunWriteLock(file, () => existsSync(`${file}.write.lock`), windowsWithoutTheRight)).toBe(true);
      expect(readdirSync(root)).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('on Windows a lock is taken from a process that is gone, never from one that runs', () => {
    const root = mkdtempSync(join(tmpdir(), 'run-lock-win-owner-'));
    try {
      const file = join(root, 'run.json');
      const hold = (pid: number) => {
        const staged = `${file}.write.lock.${pid}.staged`;
        mkdirSync(staged);
        // a start time that fits no process: without `ps` it must not be read as «gone»
        writeFileSync(join(staged, 'owner.json'), JSON.stringify({ pid, started: 1 }));
        symlinkSync(staged, `${file}.write.lock`, 'junction');
      };
      hold(2 ** 30);
      expect(withRunWriteLock(file, () => 'ok', windowsWithoutTheRight)).toBe('ok');
      hold(process.pid);
      expect(() => withRunWriteLock(file, () => 'stolen', windowsWithoutTheRight)).toThrow(/write lock is held/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 15_000);
});
