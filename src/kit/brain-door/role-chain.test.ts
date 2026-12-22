// The door's chain of a role comes from roles.yaml / brain-door.yaml — every step a route, or shown with the reason it is none.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLlmPack } from '../resource-facts/llm-pack.js';
import { modelForIn } from '../resource-facts/llm-roles.js';
import { BrainDoor, liveDoorIo, roleAliasRoutes } from './live.js';

test('every alias of the hand tiers names a route · an unknown alias names none', () => {
  const raw = loadLlmPack().raw!;
  for (const use of ['hand-hard', 'hand-medium', 'hand-easy']) for (const phase of ['subscription', 'no-subscription'] as const) {
    const m = modelForIn(raw, { use }, phase)!;
    for (const a of [...m.order, ...m.fallback]) expect(`${use} ${a.alias}: ${roleAliasRoutes(a)?.length ? 'route' : 'none'}`).toBe(`${use} ${a.alias}: route`);
  }
  expect(roleAliasRoutes({ alias: 'agy', provider: 'agy', model: 'gemini-4-hydrogen-high', pays: 'subscription' })).toEqual(['gemini-acp']);
  expect(roleAliasRoutes({ alias: 'no-such', provider: '?', model: '?', pays: 'subscription' })).toBeNull();
});

test('the shipped implement order: agy hydrogen medium · Claude · GLM · codex without `default` · grok', () => {
  const root = mkdtempSync(join(tmpdir(), 'role-chain-'));
  try {
    const door = new BrainDoor({ ...liveDoorIo(root), roleSteps: () => [{ id: 'ghost', unresolved: 'no route' }, 'gemini-acp', 'not-a-route'] });
    const chain = door.candidatesFor('implement');
    expect(chain.map(c => c.id)).toEqual(['gemini-acp-medium', 'claude-acp', 'glm', 'terra-team', 'terra-third', 'grok']);
    expect(chain.every(c => c.billing === 'subscription' && !c.unresolved && !c.accounts.includes('default'))).toBe(true);
    expect(chain[0]).toMatchObject({ model: 'gemini-4-hydrogen-medium', pool: 'Gemini Models' });
    expect(door.candidatesFor('hand-medium').map(c => c.unresolved ?? c.id)).toEqual(['no route', 'gemini-acp', '«not-a-route» names no route in llm/catalog.yaml']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
