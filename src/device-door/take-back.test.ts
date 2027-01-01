import { describe, expect, test } from 'bun:test';
import { isTakeBackSentence, selectTakeBack, TAKEN_BACK } from './take-back.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecRequestRunner } from '../exec-requests/runner.js';
import { ExecRequestStore } from '../exec-requests/store.js';
import type { Device } from './device-list.js';

const tablet = { says: [['say-a', 'a'], ['say-b', 'b']] } as unknown as Device;

describe('take-back selection', () => {
  test('selects the latest live wish from this device only', () => {
    expect(selectTakeBack(tablet, [{ id: 'a', status: 'running' }, { id: 'b', status: 'done' }, { id: 'other', status: 'running' }])).toEqual({ kind: 'live', id: 'a' });
    expect(selectTakeBack(tablet, [{ id: 'other', status: 'running' }], 'other')).toEqual({ kind: 'none' });
  });
  test('distinguishes a finished requested wish from no wish', () => {
    expect(selectTakeBack(tablet, [{ id: 'b', status: 'done' }], 'b')).toEqual({ kind: 'finished' });
    expect(selectTakeBack(tablet, [])).toEqual({ kind: 'none' });
  });
  test('recognizes cancellation without treating a longer wish as cancellation', () => {
    for (const said of ['아니야, 취소', '취소', '취소!', 'Cancel', 'No, cancel that.', 'キャンセル', 'いいえ、キャンセル。', '取消', '取消。']) expect([said, isTakeBackSentence(said)]).toEqual([said, true]);
    for (const said of ['예약 취소해 줘', '취소선 그려 줘', 'cancel my order', 'キャンセル待ちの絵', '取消订单', '']) expect([said, isTakeBackSentence(said)]).toEqual([said, false]);
  });
});

test('a wish taken back stays over whatever comes later, and nothing of a finished one is kept', async () => {
  const root = mkdtempSync(join(tmpdir(), 'take-back-')), plans: ((said: string | Error) => void)[] = [];
  try {
    const store = new ExecRequestStore(root), runner = new ExecRequestRunner({ root, store, graphs: async () => [],
      plan: () => new Promise((go, no) => plans.push((said) => said instanceof Error ? no(said) : go([{ seat: 'COO', title: 't', graphId: '', inputs: {}, said }]))) });
    const kept = (runner as unknown as { stops: Map<string, unknown> }).stops, ask = async () => { const n = plans.length, { id } = runner.submit('하나 해 줘', undefined, 'device'); while (plans.length === n) await Bun.sleep(1); return id; };
    const [late, broken, good, bad] = [await ask(), await ask(), await ask(), await ask()]; expect(kept.size).toBe(4);
    expect([runner.stopDevice(late), runner.stopDevice(broken), runner.stopDevice(late), runner.stopDevice('nobody')]).toEqual(['stopped', 'stopped', 'done', 'gone']);
    plans[0]!('too late'); plans[1]!(new Error('too late')); plans[2]!('here'); plans[3]!(new Error('broke'));
    for (let n = 0; kept.size && n < 500; n += 1) await Bun.sleep(2); // not-policy: one second for a busy computer
    expect([kept.size, ...[late, broken, good, bad].map((id) => [store.get(id)?.status, store.get(id)?.summary])]).toEqual([0, ['failed', TAKEN_BACK], ['failed', TAKEN_BACK], ['done', 'here'], ['failed', 'broke']]);
    expect(runner.stopDevice(good)).toBe('done');
    expect(runner.stopDevice(runner.submit('내 일', undefined).id)).toBe('gone'); // what the person asks in his app is no device's
  } finally { rmSync(root, { recursive: true, force: true }); }
});
