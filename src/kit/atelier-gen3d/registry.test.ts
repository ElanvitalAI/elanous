import { expect, test } from 'bun:test';
import type { Gen3dEngine } from './contract.js';
import { pickEngine } from './registry.js';

function engine(id: string, connected: boolean): Gen3dEngine<undefined> {
  return { id, availability: () => connected ? { ok: true, source: 'seat' } : { ok: false, need: 'code', line: 'connect' },
    generate: async () => { throw new Error('Selection must not generate'); } };
}

test('automatic selection follows policy order, skipping unavailable and unregistered engines', async () => {
  const engines = [engine('meshy', true), engine('runpod', false), engine('higgsfield', true)];
  const picked = await pickEngine(['missing', 'runpod', 'higgsfield', 'meshy'], engines, undefined);
  expect(picked.engine?.id).toBe('higgsfield');
});

test('explicit choice takes priority and never falls through', async () => {
  const order = ['runpod', 'meshy', 'higgsfield'];
  const engines = [engine('runpod', true), engine('meshy', true), engine('higgsfield', false)];
  expect((await pickEngine(order, engines, undefined, 'meshy')).engine?.id).toBe('meshy');
  expect((await pickEngine(order, engines, undefined, 'higgsfield')).engine).toBeNull();
  expect((await pickEngine(order, engines, undefined, 'unknown')).engine).toBeNull();
});

test('automatic selection prefers an own key over an earlier class seat', async () => {
  const personal: Gen3dEngine<undefined> = { ...engine('meshy', true), availability: () => ({ ok: true, source: 'own-key' }) };
  const engines = [engine('runpod', true), personal];
  expect((await pickEngine(['runpod', 'meshy'], engines, undefined)).engine?.id).toBe('meshy');
  expect((await pickEngine(['runpod', 'meshy'], engines, undefined, 'runpod')).engine?.id).toBe('runpod');
});
