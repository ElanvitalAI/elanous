import { describe, expect, test } from 'bun:test';
import { classifyEnvelope } from './index.js';
import { applyGoalWrite, type GoalWrite } from './goal-queue.js';
import { loadFleetConductorPolicy, nodeAutopsy, readLedger, type ConductorPorts } from './graph-nodes.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const policy = loadFleetConductorPolicy();
describe('CLOSE-NAMES-ITS-CAUSE', () => {
  test.each([
    ['needs-decompose', 'child-needs-decompose'],
    ['already-on-main', 'already-on-main'],
    ['no tool ran', 'relay-no-tool'],
    ['brain relay unauthorized', 'brain-relay-unauthorized'],
    ['git status: must be run in a work tree', 'git-worktree'],
    ['last message file error', 'last-message-file'],
  ])('%s has its own name', (summary, cls) => {
    expect(classifyEnvelope(summary, policy).cls).toBe(cls);
  });
  test('PR-only summary is a repair', () => {
    expect(classifyEnvelope('PR #123', policy)).toMatchObject({ action: 'repair', pr: 123 });
  });
  test('historical failed goals are not rewritten by autopsy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cause-reread-'));
    try {
      // 출처: 합성 부검 픽스처 — 실패 후 저장된 원장 한 행.
      const goal = { id: 'OLD', version: 'test', kind: 'implement', world: 'fleet', priority: 'P0', title: 't', done: 'd', route: 'goal', why: 'unclassified', status: 'failed', attempts: Number(false), at: '2026-12-23T00:00:00Z', triedHosts: [], cls: 'unclassified', summary: 'git status: must be run in a work tree' }; // 출처: 합성 원장 픽스처
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { OLD: goal }, batches: {}, pregates: {} }));
      const deps = { dir, now: new Date('2026-12-23T01:00:00Z'), runId: 'test', policy, ports: {} as ConductorPorts };
      nodeAutopsy(deps);
      expect(readLedger(deps).goals.OLD).toMatchObject({ status: 'failed', cls: 'unclassified' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('only a current, named doctor answer releases the wait', () => {
    const row = { id: 'WAIT', version: 'test', kind: 'implement', world: 'fleet', priority: 'P0', title: 't', done: 'd', route: 'goal' as const, why: '', status: 'autopsy', attempts: Number(false), at: '2026-12-23T00:00:00Z', triedHosts: [], goal: 'work', batch: 'b', wait: { code: 'cause-unnamed', since: '2026-12-23T01:00:00Z', at: '2026-12-23T01:00:00Z', why: 'doctor' } }; // 출처: 합성 원장 픽스처
    const write: GoalWrite = { op: 'triage', id: 'WAIT', batch: 'b', at: '2026-12-23T01:01:00Z', cause: 'disk-full', way: 'again', note: 'free disk', by: 'RUN-DOCTOR' };
    const rows = { WAIT: row };
    for (const bad of [{ cause: 'unnamed' }, { at: 'invalid' }, { at: '2026-12-23T00:59:00Z' }, { batch: 'old' }, { way: 'unknown' }]) {
      applyGoalWrite(rows, { ...write, ...bad });
      expect(rows.WAIT.status).toBe('autopsy');
      expect(rows.WAIT.wait?.code).toBe('cause-unnamed');
    }
    applyGoalWrite(rows, write);
    expect(rows.WAIT).toMatchObject({ status: 'verified', cls: 'disk-full' });
    expect(rows.WAIT.wait).toBeUndefined();
    applyGoalWrite(rows, write);
    expect(rows.WAIT.status).toBe('verified');
  });
  test.each(['MERGED', 'OPEN', 'unreadable', 'throws'])('repair PR %s is reconciled before retry', state => {
    const dir = mkdtempSync(join(tmpdir(), 'repair-ended-'));
    try {
      const id = 'LAND-REPAIR-7';
      // 출처: R-TST36 · graph-nodes.ts:2028 — 새 수리의 초기 재시도 횟수.
      const goal = { id, version: 'test', kind: 'land-repair', world: 'ops', priority: 'P0', title: 'repair', done: '', route: 'goal', why: '', status: 'autopsy', attempts: 0, at: '2026-12-23T00:00:00Z', triedHosts: [], summary: 'unknown', goal: 'repair' };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
      const ports = { prView: () => { if (state === 'throws') throw Error('unreadable'); return state === 'unreadable' ? null : { state, head: 'a'.repeat(40) }; }, mail: () => true } as unknown as ConductorPorts;
      const deps = { dir, now: new Date('2026-12-23T01:00:00Z'), runId: 'test', policy, ports };
      nodeAutopsy(deps);
      expect(readLedger(deps).goals[id]?.status).toBe(state === 'MERGED' ? 'done' : 'autopsy');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('quoted old errors cannot classify the failure', () => {
    expect(classifyEnvelope('unknown\n[last-answer] git status: must be run in a work tree', policy).cls).toBe('unclassified');
  });
});
