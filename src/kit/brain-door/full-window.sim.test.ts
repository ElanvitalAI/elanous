// SIM — 12-22: a gemini route looked only for the row named after its pool; the row had another name, 100 % read as «unknown» and it was picked.
// Every subscription route of the shipped catalog, asked by name (a pinned brain is the same ask), is refused while its provider's windows are full.
import { expect, test } from 'bun:test';
import { loadLlmCatalog } from '../resource-facts/llm-catalog.js';
import { brainFor, renamedPool, type DoorFacts } from './door.js';
import { catalogCandidate } from './live.js';
import { loadBrainDoorPolicy } from './policy.js';

const policy = loadBrainDoorPolicy().policy!;
const routes = loadLlmCatalog().models.flatMap(m => m.routes).filter(r => r.billing === 'subscription').map(r => r.name);
const ask = (id: string, account: string, usedPercent: number) => {
  const c = catalogCandidate(policy, id)!;
  const facts: DoorFacts = { book: new Map(), caps: {}, defaultCapPct: 95, pace: {}, curvePolicy: null, usage: [{ provider: c.provider, account, usedPercent, status: 'ok' }] };
  return brainFor({ role: 'prepare', host: 'h', nowMs: Date.now(), candidates: [c] }, facts, policy);
};

test('a full window refuses every route of its provider, whatever the row is called', () => {
  expect(routes).not.toEqual([]);
  const nameOf = (id: string) => catalogCandidate(policy, id)!.accounts[0] ?? 'renamed by the vendor';
  expect(routes.filter(id => ask(id, nameOf(id), 100).ok)).toEqual([]);
  expect(routes.filter(id => !ask(id, nameOf(id), 10).ok)).toEqual([]);
});
test('accounts are not pools: one codex account at 100 % says nothing about another', () => {
  expect(ask('terra-third', 'default', 100).ok).toBe(true);
});
test('its own row decides when there is one: another pool or account at 100 % does not take it out', () => {
  const c = catalogCandidate(policy, 'gemini-acp-medium')!;
  const usage = [{ provider: c.provider, account: c.pool!, usedPercent: 10, status: 'ok' }, { provider: c.provider, account: 'other pool', usedPercent: 100, status: 'ok' }] as DoorFacts['usage'];
  const facts: DoorFacts = { book: new Map(), caps: {}, defaultCapPct: 95, pace: {}, curvePolicy: null, usage };
  expect(brainFor({ role: 'prepare', host: 'h', nowMs: Date.now(), candidates: [c] }, facts, policy).ok).toBe(true);
});
test('a renamed pool is named with the rows the vendor sends now; a found pool or an unmeasured vendor is not', () => {
  const c = catalogCandidate(policy, 'gemini-acp-medium')!;
  const row = (account: string) => ({ provider: c.provider, account, usedPercent: 10, status: 'ok' }) as DoorFacts['usage'][number];
  expect(renamedPool(c, [row('new name')])).toEqual({ provider: c.provider, pool: c.pool!, rows: ['new name'] });
  expect(renamedPool(c, [row(c.pool!), row('new name')])).toBeNull();
  expect(renamedPool(c, [])).toBeNull();
});
