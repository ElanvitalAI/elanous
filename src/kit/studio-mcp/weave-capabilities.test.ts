import { expect, test } from 'bun:test';
import setup from '../../../graphs/policies/booth-studio-strings/setup.yaml';
import { createStudioRegistry, type StudioContext } from './registry.js';
import { studioContractId } from './weave-contract.js';
import { studioWeaveRegistry } from './weave-capabilities.js';

const base: StudioContext = { cwd: process.cwd(), runner: { async run() { throw Error('unexpected'); } } };

test('fresh one-to-one declarations use each command schema', () => {
  const commands = createStudioRegistry();
  const build = () => studioWeaveRegistry(() => base);
  const registry = build();
  expect(build().providers).not.toBe(registry.providers);
  expect(Object.keys(registry.contracts)).toHaveLength(commands.size);
  expect(registry.providers).toHaveLength(commands.size);
  for (const [key, command] of commands) {
    const id = studioContractId(key);
    expect(registry.contracts[id].input).toBe(command.input);
    expect(registry.contracts[id].output).toEqual(command.output ?? { type: 'object' });
    expect(registry.providers.filter(p => p.provides.length === 1 && p.provides[0] === id)).toHaveLength(1);
  }
});

test('image sees only schema keys and returns localized refusals or the original result', async () => {
  const invoke = (ctx: StudioContext) => studioWeaveRegistry(() => ctx).providers
    .find(p => p.provides[0] === studioContractId('image'))!.invoke({
      graphId: 'canvas', nodeId: 'image', runId: 'demo', outputs: {},
      input: { prompt: 'nurion', context: {}, extra: 'ignored' },
    });
  for (const locale of ['ko', 'en'] as const) {
    expect(await invoke({ ...base, locale })).toEqual({
      ok: false, outcome: 'fail', error: setup.locales[locale]['setup.imageMissing'], costUsd: 0,
    });
  }
  const result = { png_path: 'demo.png', seconds: 0 };
  expect(await invoke({ ...base, imageRunner: { async run() { return result; } } }))
    .toEqual({ ok: true, outcome: 'ok', result, costUsd: 0 });
});
