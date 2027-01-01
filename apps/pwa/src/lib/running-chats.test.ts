import { expect, test } from 'bun:test';
import { cardToSummary } from './sessions-service';
import { runningFromServer } from './running-from-server';
import type { SessionStoreCard } from './sessions-store-api';

const card = { id: 'chat', messageCount: 1, updatedAt: '', preview: '', source: 'pwa' } as SessionStoreCard;

test('approval and terminal snapshots reconcile on each client', () => {
  const local = [{ sessionId: 'chat' }];
  for (const turn of ['waiting-for-you', 'waiting-for-you'] as const) {
    const summary = cardToSummary({ ...card, turn });
    expect(summary.turn).toBe('waiting-for-you');
    expect(runningFromServer(true, [summary], local)).toEqual([{ sessionId: 'chat' }]);
  }
  for (const turn of [null, null] as const) {
    const summary = cardToSummary({ ...card, turn });
    expect(runningFromServer(true, [summary], local)).toEqual([]);
  }
  expect(runningFromServer(false, [], local)).toEqual([{ sessionId: 'chat' }]);
  expect(runningFromServer(true, [], local)).toEqual([]);
});
