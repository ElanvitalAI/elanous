import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createRehydrateProcessState, loadRehydrateBundle, loadSessionRehydratePolicy,
  normalizeActorId, rehydrateActorFirstTurn, resetRehydrateProcessStateForTest,
  saveRehydrateBundle,
} from './session-rehydrate.js';

const dirs: string[] = [];
const mkRoot = () => {
  const d = mkdtempSync(join(tmpdir(), 'session-rehydrate-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  resetRehydrateProcessStateForTest();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('session-rehydrate policy and boundaries', () => {
  test('loads graphs/policies/session-rehydrate.yaml with positive bounds and rejects traversal actorIds', () => {
    const policy = loadSessionRehydratePolicy();
    expect(policy.subdir).toBe('session-rehydrate');
    expect(policy.maxBundleBytes).toBe(131072);
    expect(policy.readRetries).toBe(1);
    expect(normalizeActorId('actor-alpha')).toBe('actor-alpha');
    expect(normalizeActorId('../etc/passwd')).toBeNull();
    expect(normalizeActorId('a/b')).toBeNull();
    expect(normalizeActorId('')).toBeNull();
  });

  test('detects cross-actor file swap (actorId mismatch) and symlink escape', () => {
    const root = mkRoot();
    const saved = saveRehydrateBundle('actor-one', {
      projection: { memoryIndexLines: ['- [m1]'], directives: ['crown-one'] },
      workSet: { cells: [{ kind: 'cell', id: 'CELL-1' }], prs: [], leases: [] },
      summary: { goal: 'g1', lastVerifiedState: 'ok', pendingDecisions: [], conversationSummary: 's1' },
    }, { stateRoot: root });
    expect(saved.ok).toBe(true);

    // Copy actor-one's file into actor-two's path → actorId mismatch must refuse
    const storeDir = join(root, 'session-rehydrate');
    writeFileSync(join(storeDir, 'actor-two.json'), JSON.stringify(saved.bundle), 'utf8');
    const swapped = loadRehydrateBundle('actor-two', { stateRoot: root });
    expect(swapped.ok).toBe(false);
    expect(swapped.error).toContain('actor-mismatch');

    // Symlink target refused on both load and save
    const outside = join(root, 'outside.json');
    writeFileSync(outside, JSON.stringify({ ...saved.bundle, actorId: 'actor-link' }), 'utf8');
    symlinkSync(outside, join(storeDir, 'actor-link.json'));
    expect(loadRehydrateBundle('actor-link', { stateRoot: root }).ok).toBe(false);
    const saveLink = saveRehydrateBundle('actor-link', {
      projection: { memoryIndexLines: [], directives: [] },
      workSet: { cells: [], prs: [], leases: [] },
      summary: { goal: 'x', lastVerifiedState: 'x', pendingDecisions: [], conversationSummary: 'x' },
    }, { stateRoot: root });
    expect(saveLink.ok).toBe(false);
    expect(saveLink.event.kind).toBe('write-failed');
  });

  test('persists bundle without manual HANDOFF and re-injects on restart, codex<->claude switch, and seat move', () => {
    const root = mkRoot();
    const saved = saveRehydrateBundle('actor-main', {
      seat: 'SEAT-1',
      provider: 'codex',
      model: 'codex-runtime',
      projection: { memoryIndexLines: ['- [mem-a]'], directives: ['crown-1201-keep'] },
      workSet: {
        cells: [{ kind: 'cell', id: 'CELL-REHYDRATE', status: 'yellow' }],
        prs: [{ kind: 'pr', id: '#41999', status: 'OPEN' }],
        leases: [{ kind: 'lease', id: 'lease-1' }],
      },
      summary: {
        goal: '세션 연속성 보장',
        lastVerifiedState: 'unit 10/10 pass',
        pendingDecisions: ['다음 칸 집기'],
        conversationSummary: '구현 완료 후 검증 진행 중',
      },
    }, { stateRoot: root });
    expect(saved.ok).toBe(true);
    expect(saved.bundle?.manualHandoffUsed).toBe(false);

    const proc = createRehydrateProcessState();
    const first = rehydrateActorFirstTurn(
      { actorId: 'actor-main', sessionId: 's1', seat: 'SEAT-1', provider: 'codex', model: 'codex-runtime' },
      { stateRoot: root, processState: proc },
    );
    expect(first.injected).toBe(true);
    expect(first.transition).toBe('restart');
    expect(first.text).toContain('CELL-REHYDRATE');
    expect(first.text).toContain('#41999');
    expect(first.text).toContain('lease-1');
    expect(first.text).toContain('crown-1201-keep');
    expect(first.text).toContain('수기 HANDOFF=0');

    // Second turn on same runtime skips duplicate injection
    const second = rehydrateActorFirstTurn(
      { actorId: 'actor-main', sessionId: 's1', seat: 'SEAT-1', provider: 'codex', model: 'codex-runtime' },
      { stateRoot: root, processState: proc },
    );
    expect(second.injected).toBe(false);
    expect(second.transition).toBe('already-injected');

    // Model switch codex -> claude re-injects
    const switched = rehydrateActorFirstTurn(
      { actorId: 'actor-main', sessionId: 's1', seat: 'SEAT-1', provider: 'claude', model: 'claude-runtime' },
      { stateRoot: root, processState: proc },
    );
    expect(switched.injected).toBe(true);
    expect(switched.transition).toBe('model-switch');
    expect(switched.text).toContain('CELL-REHYDRATE');

    // Seat relocation SEAT-1 -> SEAT-2 re-injects
    const moved = rehydrateActorFirstTurn(
      { actorId: 'actor-main', sessionId: 's2', seat: 'SEAT-2', provider: 'claude', model: 'claude-runtime' },
      { stateRoot: root, processState: proc },
    );
    expect(moved.injected).toBe(true);
    expect(moved.transition).toBe('seat-move');
  });

  test('persistent read failure records failure + retry without hanging or throwing', () => {
    const root = mkRoot();
    saveRehydrateBundle('actor-bad', {
      projection: { memoryIndexLines: [], directives: [] },
      workSet: { cells: [], prs: [], leases: [] },
      summary: { goal: 'g', lastVerifiedState: 'ok', pendingDecisions: [], conversationSummary: 's' },
    }, { stateRoot: root });
    const res = rehydrateActorFirstTurn(
      { actorId: 'actor-bad', sessionId: 's-bad', provider: 'codex', model: 'codex-runtime' },
      {
        stateRoot: root,
        processState: createRehydrateProcessState(),
        readBundleText: () => { throw new Error('EIO: permanent read failure'); },
      },
    );
    expect(res.ok).toBe(false);
    expect(res.injected).toBe(false);
    expect(res.events.map((e) => e.kind)).toEqual(['read-failed', 'read-retry', 'read-failed']);
  });
});
