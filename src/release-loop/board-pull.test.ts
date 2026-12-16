// BRD-SUPPLY-PULL-ACTS — the board steward pull door (pure · literal expectations).
import { describe, expect, test } from 'bun:test';
import { boardPullDecision, loadBoardPullPolicy, type BoardPullInput } from './board-pull.js';
import type { ChecklistItem } from './checklist.js';
import type { ReleaseSchedule } from './release-schedule.js';

const order = (a: string, b: string) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let k = 0; k < 3; k++) if (x[k] !== y[k]) return x[k]! - y[k]!; return 0; };
const NOW = Date.parse('2026-12-16T10:00:00Z');
const row = (version: string, landBy: string) => ({ version, cutAt: landBy, landBy } as unknown as ReleaseSchedule);
const rows = [row('0.4.16', '2026-12-15T19:00:00Z'), row('0.4.17', '2026-12-16T19:00:00Z'), row('0.4.18', '2026-12-17T19:00:00Z'), row('0.4.19', '2026-12-18T19:00:00Z')];
const cell = (id: string, o: Partial<ChecklistItem> = {}) => ({ id, title: id, status: 'yellow', priority: 'P0', ...o } as unknown as ChecklistItem);
const policy = { seats: ['BRD'], priorities: ['P0', 'P1'] };
const base = (o: Partial<BoardPullInput> = {}): BoardPullInput => ({
  id: 'NEXT-P0', from: '0.4.18', to: '0.4.17', seat: 'BRD', rows, backlog: ['0.9.0'], released: '0.4.16', now: NOW, order, policy,
  snapshots: new Map<string, ChecklistItem[]>([['0.4.17', [cell('PRE-DONE', { status: 'green' })]], ['0.4.18', [cell('NEXT-P0', { predecessors: ['PRE-DONE'] }), cell('OWNED', { owner: 'TC' }),
    cell('LOW', { priority: 'P2' }), cell('BLOCKED', { predecessors: ['LATER'] })]], ['0.4.19', [cell('NN-P1', { priority: 'P1' }), cell('LATER')]]]), ...o,
});

describe('BRD-SUPPLY-PULL-ACTS · board steward pull', () => {
  test('the shipped policy names BRD and P0/P1', () => {
    expect(loadBoardPullPolicy()).toEqual({ seats: ['BRD'], priorities: ['P0', 'P1'] });
    expect(loadBoardPullPolicy('{{{')).toEqual({ seats: [], priorities: [] });
  });
  test('BRD pulls an unowned ready P0 from the next board and a P1 from the next-next board onto the working board', () => {
    expect(boardPullDecision(base())).toEqual({ ok: true });
    expect(boardPullDecision(base({ id: 'NN-P1', from: '0.4.19' }))).toEqual({ ok: true });
  });
  test('not a steward pull → null (the seat door decides): another seat · a forward move', () => {
    expect(boardPullDecision(base({ seat: 'TC' }))).toBeNull();
    expect(boardPullDecision(base({ from: '0.4.17', to: '0.4.18' }))).toBeNull();
  });
  test('refused with a reason: owned · P2 · predecessor on a later board · not the working board · missing cell', () => {
    expect(boardPullDecision(base({ id: 'OWNED' }))).toEqual({ ok: false, why: 'OWNED: 주인 있는 칸(TC) — 주인이 옮긴다' });
    expect(boardPullDecision(base({ id: 'LOW' }))).toEqual({ ok: false, why: 'LOW: 우선순위 P2 — P0/P1 만 당긴다' });
    expect(boardPullDecision(base({ id: 'BLOCKED' }))).toEqual({ ok: false, why: 'BLOCKED: 선행 칸 LATER(0.4.19)이 지금 판 뒤에 있다' });
    expect(boardPullDecision(base({ id: 'NN-P1', from: '0.4.19', to: '0.4.18' }))).toEqual({ ok: false, why: '당김은 지금 판(0.4.17)으로만' });
    expect(boardPullDecision(base({ id: 'GONE' }))).toEqual({ ok: false, why: '없는 칸: GONE' });
    const far = [...rows, row('0.4.20', '2026-12-19T19:00:00Z')];
    const snaps = new Map(base().snapshots); snaps.set('0.4.20', [cell('FAR-P0')]);
    expect(boardPullDecision(base({ id: 'FAR-P0', from: '0.4.20', rows: far, snapshots: snaps }))).toEqual({ ok: false, why: '0.4.20: 지금 판 다음·다다음의 열린 판에서만 당긴다' });
  });
});
