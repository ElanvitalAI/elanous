import { expect, test } from 'bun:test';
import { authorizeEpisodeCall, recordEpisodeCall, type CostRequest, type CostReceipt } from './resolve.js';

test('reserves before call, records a receipt and asks once before exceeding the episode budget', async () => {
  const rows: CostReceipt[] = [];
  const cards: string[] = [];
  let reserved = 0;
  const ledger = {
    reserve: async (r: CostReceipt) => { rows.push(r); reserved += r.estimate; },
    finish: async (id: string, actual: number | null, artifactId: string) => {
      const row = rows.find(r => r.callId === id)!;
      Object.assign(row, { actual, artifactId });
    },
  };
  const request = (n: number): CostRequest => ({ callId: `call-${n}`, episodeId: 'episode', budget: { limit: 2, spent: reserved }, estimate: 0.75, provider: 'fixture', model: 'fixture', source: 'seat', version: '1', artifactId: `artifact-${n}`, ledger, card: async reason => { cards.push(reason); return true; }, shotApproved: true });
  for (let n = 1; n <= 3; n++) {
    const input = request(n);
    expect((await authorizeEpisodeCall(input)).allowed).toBe(true);
    await recordEpisodeCall({ ...input, estimate: 0.75, ledger, actual: 0.5 });
  }
  expect(rows).toHaveLength(3);
  expect(rows.map(r => r.actual)).toEqual([0.5, 0.5, 0.5]);
  expect(cards).toEqual(['budget']);
});

test('missing budget, estimate, ledger and shot approval all deny and show a card', async () => {
  const cards: string[] = [];
  const base: CostRequest = { callId: 'call', episodeId: 'episode', budget: { limit: 2, spent: 0 }, estimate: 0.5, provider: 'fixture', model: 'fixture', source: 'seat', version: '1', artifactId: 'artifact', ledger: { reserve: async () => {}, finish: async () => {} }, card: async reason => { cards.push(reason); return true; }, shotApproved: true };
  for (const patch of [{ budget: null }, { estimate: null }, { ledger: null }, { estimate: 1.01, shotApproved: false }, { ledger: { ...base.ledger!, reserve: async () => { throw Error('private'); } } }]) {
    expect((await authorizeEpisodeCall({ ...base, ...patch })).allowed).toBe(false);
  }
  expect(cards).toEqual(['budget-missing', 'estimate-missing', 'ledger', 'shot-approval', 'ledger']);
});
