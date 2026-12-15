import { expect, test } from 'bun:test';
import { createStudioRegistry } from './registry.js';
import { studioContractId } from './weave-contract.js';

test('registry and upcoming commands have distinct lowerable capability IDs', () => {
  const commands = new Set([...createStudioRegistry().keys(), 'booth.render', 'video']);
  const contracts = Array.from(commands, studioContractId);
  expect(new Set(contracts).size).toBe(commands.size);
  expect(studioContractId('booth.place')).toBe('studio.booth-place@1');
  expect(studioContractId('open.in_atelier')).toBe('studio.open-in-atelier@1');
  for (const id of contracts) {
    expect(id).toMatch(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*@[1-9]\d*$/);
    expect(id).toMatch(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+@[1-9]\d*$/);
  }
});
